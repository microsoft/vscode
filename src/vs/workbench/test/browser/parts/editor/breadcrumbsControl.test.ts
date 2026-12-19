/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, SinonSpy, spy, stub } from 'sinon';
import { Dimension } from '../../../../../base/browser/dom.js';
import { BreadcrumbsWidget } from '../../../../../base/browser/ui/breadcrumbs/breadcrumbsWidget.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService, IContextViewService, IContextMenuMenuDelegate } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { IQuickAccessController } from '../../../../../platform/quickinput/common/quickAccess.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { BreadcrumbsService, IBreadcrumbsService } from '../../../../browser/parts/editor/breadcrumbs.js';
import { BreadcrumbsControl, BreadcrumbsControlFactory, IBreadcrumbsControlOptions } from '../../../../browser/parts/editor/breadcrumbsControl.js';
import { BreadcrumbsPicker } from '../../../../browser/parts/editor/breadcrumbsPicker.js';
import { IEditorGroupsView, IEditorGroupView } from '../../../../browser/parts/editor/editor.js';
import { IEditorPartOptions, IVisibleEditorPane } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IFilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { dirname } from '../../../../../base/common/resources.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IOutline, IOutlineService } from '../../../../services/outline/browser/outline.js';
import { IWorkspaceFolderLabelService, WorkspaceFolderLabelService } from '../../../../services/workspaces/common/workspaceFolderLabelService.js';
import { createFileStat, TestFileService } from '../../../common/workbenchTestServices.js';
import { TestFileEditorInput, workbenchInstantiationService } from '../../workbenchTestServices.js';

suite('BreadcrumbsControl', () => {
	const resource = URI.file('/path/image.svg');
	const disposables = new DisposableStore();
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;
	let configurationService: TestConfigurationService;
	let contextViewService: IContextViewService;
	let control: BreadcrumbsControl;
	let widget: BreadcrumbsWidget;
	let container: HTMLElement;
	let editorElement: HTMLButtonElement;
	let group: IEditorGroupView;
	let activeGroup: IEditorGroupView;
	let editorFocusCalls: number;
	let pendingEditorFocus: (() => void)[];
	let fileRead: DeferredPromise<void>;
	let pickerShow: SinonSpy<Parameters<typeof BreadcrumbsPicker.prototype.show>, Promise<void>>;
	let outlineReveals: boolean[];
	let quickAccessPrefixes: string[];
	let outlineViewEvents: string[];

	setup(() => {
		editorFocusCalls = 0;
		pendingEditorFocus = [];
		outlineReveals = [];
		quickAccessPrefixes = [];
		outlineViewEvents = [];
		fileRead = new DeferredPromise<void>();
		pickerShow = spy(BreadcrumbsPicker.prototype, 'show');
		configurationService = new TestConfigurationService({
			breadcrumbs: { filePath: 'on', symbolPath: 'on', useQuickPick: false, icons: true },
			explorer: { decorations: { colors: false, badges: false } }
		});
		instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
			fileService: () => disposables.add(new class extends TestFileService {
				override async resolve(uri: URI): Promise<IFileStatWithMetadata> {
					await fileRead.p;
					return createFileStat(uri, false, false, true, false, [{ resource }]);
				}
			})
		}, disposables);
		contextViewService = instantiationService.get(IContextViewService);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IBreadcrumbsService, new BreadcrumbsService());
		instantiationService.stub(IWorkspaceFolderLabelService, new WorkspaceFolderLabelService());
		instantiationService.stub(IQuickInputService, new class extends mock<IQuickInputService>() {
			override readonly quickAccess = new class extends mock<IQuickAccessController>() {
				override show(prefix: string) {
					quickAccessPrefixes.push(prefix);
				}
			};
		});

		container = mainWindow.document.createElement('div');
		editorElement = mainWindow.document.createElement('button');
		container.appendChild(editorElement);
		mainWindow.document.body.appendChild(container);
	});

	teardown(async () => {
		contextViewService.hideContextView();
		disposables.clear();
		container.remove();
		restore();
		// Breadcrumb pickers defer disposing their tree until the next turn.
		await timeout(0);
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	async function createControl(withOutline = false, nestedOutline = false, editorResource = resource, viaFactory = false): Promise<BreadcrumbsControlFactory | undefined> {
		const outline: IOutline<string> = {
			uri: resource,
			outlineKind: 'test',
			isEmpty: false,
			activeElement: 'symbol',
			onDidChange: Event.None,
			config: {
				breadcrumbsDataSource: { getBreadcrumbElements: () => [{ element: 'symbol', label: 'symbol' }] },
				quickPickDataSource: { getQuickPickElements: () => [] },
				treeDataSource: { getChildren: element => element === outline ? ['symbol'] : nestedOutline && element === 'symbol' ? ['child'] : [] },
				delegate: { getHeight: () => 22, getTemplateId: () => 'symbol' },
				renderers: [{
					templateId: 'symbol',
					renderTemplate: node => node,
					renderElement: (node, _index, template: HTMLElement) => { template.textContent = node.element; },
					disposeTemplate: () => { }
				}],
				comparator: { compareByPosition: () => 0, compareByName: () => 0, compareByType: () => 0 },
				options: {
					accessibilityProvider: {
						getAriaLabel: element => element,
						getWidgetAriaLabel: () => 'Breadcrumb symbols'
					}
				}
			},
			reveal: (_element, _options, sideBySide) => { outlineReveals.push(sideBySide); },
			preview: () => {
				outlineViewEvents.push('preview');
				return toDisposable(() => outlineViewEvents.push('clearPreview'));
			},
			captureViewState: () => disposables.add(toDisposable(() => outlineViewEvents.push('restore'))),
			dispose: () => { }
		};
		instantiationService.stub(IOutlineService, new class extends mock<IOutlineService>() {
			override readonly onDidChange = Event.None;
			override async createOutline() { return withOutline ? outline : undefined; }
		});
		const input = disposables.add(new TestFileEditorInput(editorResource, 'testEditorInput'));
		const pane = new class extends mock<IVisibleEditorPane>() {
			override readonly onDidChangeControl = Event.None;
			override focus() { group.focus(); }
		};
		const groupsView = new class extends mock<IEditorGroupsView>() {
			override readonly partOptions = upcastPartial<IEditorPartOptions>({});
			override readonly onDidChangeEditorPartOptions = Event.None;
			override activateGroup(target: IEditorGroupView) {
				activeGroup = target;
				return target;
			}
		};
		group = new class extends mock<IEditorGroupView>() {
			override readonly id = 1;
			override readonly activeEditor = input;
			override readonly activeEditorPane = pane;
			override readonly groupsView = groupsView;
			override focus() {
				activeGroup = this;
				editorFocusCalls++;
				focusEditor();
				// Model a webview focus message whose delivery can outlive the focus request.
				pendingEditorFocus.push(() => focusEditor());
			}
		};
		activeGroup = new class extends mock<IEditorGroupView>() {
			override readonly id = 2;
		};
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override get activeGroup() { return activeGroup; }
		});
		const options: IBreadcrumbsControlOptions = {
			showFileIcons: false,
			showSymbolIcons: true,
			showDecorationColors: false,
			showPlaceholder: false,
			dragEditor: false
		};
		let factory: BreadcrumbsControlFactory | undefined;
		if (viaFactory) {
			factory = disposables.add(instantiationService.createInstance(BreadcrumbsControlFactory, container, group, options));
			control = factory.control!;
		} else {
			control = disposables.add(instantiationService.createInstance(BreadcrumbsControl, container, options, group));
		}
		control.update();
		control.layout(new Dimension(600, BreadcrumbsControl.HEIGHT));
		widget = instantiationService.get(IBreadcrumbsService).getWidget(group.id)!;
		if (control.model) {
			await Event.toPromise(control.model.onDidUpdate);
		}
		focusEditor();
		return factory;
	}

	async function waitForPicker(): Promise<void> {
		await pickerShow.lastCall.returnValue;
		// Hidden Electron windows update activeElement without emitting native focus events.
		if (!mainWindow.document.hasFocus()) {
			mainWindow.document.activeElement?.dispatchEvent(new FocusEvent('focus'));
		}
	}

	function focusEditor(): void {
		const previousActiveElement = mainWindow.document.activeElement;
		editorElement.focus();
		if (!mainWindow.document.hasFocus() && previousActiveElement !== editorElement) {
			previousActiveElement?.dispatchEvent(new FocusEvent('blur'));
		}
	}

	function deliverEditorFocus(): void {
		for (const focus of pendingEditorFocus.splice(0)) {
			focus();
		}
	}

	function assertPickerFocused(): void {
		const picker = contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker');
		assert.deepStrictEqual({
			activeGroup: activeGroup.id,
			editorFocusCalls,
			pickerFocused: !!picker?.contains(mainWindow.document.activeElement)
		}, { activeGroup: group.id, editorFocusCalls: 0, pickerFocused: true });
	}

	for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
		test(`does not draw a bottom border in ${theme}`, async () => {
			container.classList.add('monaco-workbench', theme);
			container.style.setProperty('--vscode-editorWidget-border', 'currentColor');
			await createControl();

			assert.strictEqual(mainWindow.getComputedStyle(control.domNode).borderBottomWidth, '0px');
		});
	}

	for (const input of ['mouse', 'keyboard'] as const) {
		for (const delivery of ['before', 'after'] as const) {
			test(`file picker keeps focus with ${input} input and editor focus delivery ${delivery} loading`, async () => {
				await createControl();
				if (input === 'mouse') {
					control.domNode.querySelector<HTMLElement>('.monaco-breadcrumb-item:last-child')!.click();
				} else {
					widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
				}

				if (delivery === 'before') {
					deliverEditorFocus();
				}
				await fileRead.complete();
				await waitForPicker();
				if (delivery === 'after') {
					deliverEditorFocus();
				}
				await timeout(0);
				assertPickerFocused();
			});
		}
	}

	test('enabling breadcrumbs.showInUntitledFiles shows untitled files and notifies the owner', async () => {
		await configurationService.setUserConfiguration('breadcrumbs.enabled', true);
		const factory = (await createControl(true, false, URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }), true))!;
		const hiddenByDefault = control.isHidden();
		let ownerNotifications = 0;
		disposables.add(factory.onDidEnablementChange(() => ownerNotifications++));

		await configurationService.setUserConfiguration('breadcrumbs.showInUntitledFiles', true);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: section => section === 'breadcrumbs.showInUntitledFiles' }));

		assert.deepStrictEqual({ hiddenByDefault, hiddenWhenEnabled: control.isHidden(), ownerNotifications }, { hiddenByDefault: true, hiddenWhenEnabled: false, ownerNotifications: 1 });
	});

	test('untitled files show their symbol path without file path elements', async () => {
		await configurationService.setUserConfiguration('breadcrumbs.showInUntitledFiles', true);
		await createControl(true, false, URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }));

		assert.deepStrictEqual({
			hidden: control.isHidden(),
			items: Array.from(control.domNode.querySelectorAll('.monaco-breadcrumb-item'), item => item.textContent)
		}, { hidden: false, items: ['symbol'] });
	});

	test('does not show a placeholder when there are no elements and showPlaceholder is false', async () => {
		await configurationService.setUserConfiguration('breadcrumbs.showInUntitledFiles', true);
		await createControl(false, false, URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }));

		assert.deepStrictEqual(Array.from(control.domNode.querySelectorAll('.monaco-breadcrumb-item'), item => item.textContent), []);
	});

	test('outline picker activates its group without focusing the editor', async () => {
		await createControl(true);
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await waitForPicker();
		deliverEditorFocus();
		await timeout(0);
		assertPickerFocused();
	});

	for (const withOutline of [false, true]) {
		for (const altKey of [false, true]) {
			test(`${altKey ? 'Alt-clicking' : 'clicking'} a ${withOutline ? 'symbol' : 'file'} in the picker`, async () => {
				await createControl(withOutline);
				const openEditor = spy(instantiationService.get(IEditorService), 'openEditor');
				widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
				await fileRead.complete();
				await waitForPicker();
				contextViewService.getContextViewElement().querySelector('.monaco-list-row')!.dispatchEvent(new MouseEvent('click', { altKey, bubbles: true }));
				await timeout(0);
				assert.deepStrictEqual({
					group: activeGroup.id,
					destination: withOutline ? outlineReveals : openEditor.firstCall?.args[1],
					viewEvents: outlineViewEvents,
					picker: contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker')
				}, {
					group: group.id,
					destination: withOutline ? [altKey] : altKey ? SIDE_GROUP : undefined,
					viewEvents: withOutline ? ['preview', 'clearPreview', ...(altKey ? ['restore'] : [])] : [],
					picker: null
				});
			});
		}

		test(`picking a ${withOutline ? 'symbol' : 'file'} closes the picker and reveals the selection`, async () => {
			await createControl(withOutline);
			const openEditor = spy(instantiationService.get(IEditorService), 'openEditor');
			widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
			await fileRead.complete();
			await waitForPicker();
			await timeout(0);
			contextViewService.getContextViewElement().querySelector('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
			await timeout(0);
			const expectedReveal = withOutline ? [false] : [
				{ resource, options: { preserveFocus: false, pinned: true, revealIfVisible: true } },
				undefined
			];
			assert.deepStrictEqual({
				activeGroup: activeGroup.id,
				reveal: withOutline ? outlineReveals : openEditor.firstCall?.args,
				picker: contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker')
			}, { activeGroup: group.id, reveal: expectedReveal, picker: null });
		});

		test(`${withOutline ? 'symbol' : 'file'} quick access activates its group without focusing the editor`, async () => {
			await configurationService.setUserConfiguration('breadcrumbs.useQuickPick', true);
			await createControl(withOutline);
			widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
			assert.deepStrictEqual({
				activeGroup: activeGroup.id,
				editorFocusCalls,
				quickAccessPrefixes
			}, { activeGroup: group.id, editorFocusCalls: 0, quickAccessPrefixes: [withOutline ? '@' : ''] });
		});

		for (const sideBySide of [false, true]) {
			test(`revealing a ${withOutline ? 'symbol' : 'file'} ${sideBySide ? 'to the side' : 'in place'} still focuses the editor`, async () => {
				await createControl(withOutline);
				const openEditor = spy(instantiationService.get(IEditorService), 'openEditor');
				widget.setSelection(widget.getItems().at(-1), sideBySide ? BreadcrumbsControl.Payload_RevealAside : BreadcrumbsControl.Payload_Reveal);
				assert.deepStrictEqual({
					activeGroup: activeGroup.id,
					editorFocusCalls,
					destination: withOutline ? outlineReveals : openEditor.lastCall.args[1]
				}, { activeGroup: group.id, editorFocusCalls: 1, destination: withOutline ? [sideBySide] : sideBySide ? SIDE_GROUP : ACTIVE_GROUP });
			});
		}
	}

	test('revealing a folder opens the next picker without focusing the editor', async () => {
		await createControl();
		widget.setSelection(widget.getItems()[0], BreadcrumbsControl.Payload_Reveal);
		await fileRead.complete();
		await waitForPicker();
		deliverEditorFocus();
		await timeout(0);
		assertPickerFocused();
	});

	test('Alt-clicking a folder only expands the hierarchy', async () => {
		const folder = URI.file('/path/folder');
		stub(instantiationService.get(IFileService), 'resolve').callsFake(async uri => createFileStat(uri, false, false, true, false,
			uri.path === folder.path ? [{ resource }] : [{ resource: folder, isFile: false, isDirectory: true }]));
		await createControl();
		const openEditor = spy(instantiationService.get(IEditorService), 'openEditor');
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await waitForPicker();
		const row = contextViewService.getContextViewElement().querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
		await timeout(0);
		assert.deepStrictEqual({
			expanded: row.getAttribute('aria-expanded'),
			opens: openEditor.callCount,
			pickerVisible: !!contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker')
		}, { expanded: 'true', opens: 0, pickerVisible: true });
	});

	test('Alt-clicking a symbol twistie only expands the hierarchy', async () => {
		await createControl(true, true);
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await waitForPicker();
		const row = contextViewService.getContextViewElement().querySelector<HTMLElement>('.monaco-list-row')!;
		row.querySelector<HTMLElement>('.monaco-tl-twistie')!.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
		await timeout(0);
		assert.deepStrictEqual({
			expanded: row.getAttribute('aria-expanded'),
			reveals: outlineReveals,
			pickerVisible: !!contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker')
		}, { expanded: 'true', reveals: [], pickerVisible: true });
	});

	test('Escape returns focus to the owning editor', async () => {
		await createControl();
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await fileRead.complete();
		await waitForPicker();
		instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('breadcrumbs.selectEditor')!.handler(accessor));
		await timeout(0);
		assert.deepStrictEqual({
			activeGroup: activeGroup.id,
			editorFocusCalls,
			editorFocused: mainWindow.document.activeElement === editorElement,
			picker: contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker')
		}, { activeGroup: group.id, editorFocusCalls: 1, editorFocused: true, picker: null });
	});

	test('moving focus outside still dismisses the picker', async () => {
		await createControl();
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await fileRead.complete();
		await waitForPicker();
		focusEditor();
		await timeout(0);
		assert.strictEqual(contextViewService.getContextViewElement().querySelector('.monaco-breadcrumbs-picker'), null);
	});

	test('repeatedly opening the picker in the active group does not focus the editor', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		await createControl();
		activeGroup = group;
		await fileRead.complete();
		for (let i = 0; i < 10; i++) {
			control.domNode.querySelector<HTMLElement>('.monaco-breadcrumb-item:last-child')!.click();
			await waitForPicker();
			deliverEditorFocus();
			await timeout(0);
			assertPickerFocused();
			focusEditor();
			await timeout(0);
		}
	}));
	test('right-clicking a file in the picker opens the Explorer context menu for that file', async () => {
		await createControl();
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await fileRead.complete();
		await waitForPicker();

		let observed: unknown;
		stub(instantiationService.get(IContextMenuService), 'showContextMenu').callsFake(delegate => {
			const menuDelegate = delegate as IContextMenuMenuDelegate;
			const contextKeyService = menuDelegate.contextKeyService!;
			observed = {
				menuId: menuDelegate.menuId,
				arg: menuDelegate.menuActionOptions?.arg,
				actionsContext: menuDelegate.getActionsContext?.(),
				folder: contextKeyService.getContextKeyValue('explorerResourceIsFolder'),
				root: contextKeyService.getContextKeyValue('explorerResourceIsRoot'),
				readonly: contextKeyService.getContextKeyValue('explorerResourceReadonly'),
				resource: contextKeyService.getContextKeyValue('resource'),
				resourceScheme: contextKeyService.getContextKeyValue('resourceScheme'),
				fileCopied: contextKeyService.getContextKeyValue('fileCopied'),
				doubleSelection: contextKeyService.getContextKeyValue('listDoubleSelection'),
				multiSelection: contextKeyService.getContextKeyValue('listMultiSelection'),
			};
		});

		const row = contextViewService.getContextViewElement().querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 12, clientY: 34 }));
		await timeout(0);

		assert.deepStrictEqual(observed, {
			menuId: MenuId.ExplorerContext,
			arg: resource,
			actionsContext: [resource],
			folder: false,
			root: false,
			readonly: false,
			resource: resource.toString(),
			resourceScheme: 'file',
			fileCopied: false,
			doubleSelection: false,
			multiSelection: false,
		});
	});

	test('right-clicking a file resolves stats for readonly checks', async () => {
		await createControl();
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await fileRead.complete();
		await waitForPicker();

		const fileService = instantiationService.get(IFileService);
		stub(fileService, 'stat').callsFake(async uri => createFileStat(uri, uri.path === resource.path));
		const readonlyCalls: { resource: string; statReadonly: boolean | undefined }[] = [];
		stub(instantiationService.get(IFilesConfigurationService), 'isReadonly').callsFake((uri, stat) => {
			const statReadonly = (stat as { readonly?: boolean } | undefined)?.readonly;
			readonlyCalls.push({ resource: uri.toString(), statReadonly });
			return uri.toString() === resource.toString() && !!statReadonly;
		});

		let observed: unknown;
		stub(instantiationService.get(IContextMenuService), 'showContextMenu').callsFake(delegate => {
			const menuDelegate = delegate as IContextMenuMenuDelegate;
			const contextKeyService = menuDelegate.contextKeyService!;
			observed = {
				readonly: contextKeyService.getContextKeyValue('explorerResourceReadonly'),
				parentReadonly: contextKeyService.getContextKeyValue('explorerResourceParentReadonly'),
			};
		});

		const row = contextViewService.getContextViewElement().querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 12, clientY: 34 }));
		await timeout(0);

		assert.deepStrictEqual({ observed, readonlyCalls }, {
			observed: { readonly: true, parentReadonly: false },
			readonlyCalls: [
				{ resource: resource.toString(), statReadonly: true },
				{ resource: dirname(resource).toString(), statReadonly: false },
			]
		});
	});

	test('right-clicking a folder in the picker marks it as an Explorer folder instead of a root', async () => {
		const folder = URI.file('/path/folder');
		stub(instantiationService.get(IFileService), 'resolve').callsFake(async uri => createFileStat(uri, false, false, true, false,
			uri.path === folder.path ? [{ resource }] : [{ resource: folder, isFile: false, isDirectory: true }]));
		await createControl();
		widget.setSelection(widget.getItems().at(-1), BreadcrumbsControl.Payload_Pick);
		await waitForPicker();

		let observed: unknown;
		stub(instantiationService.get(IContextMenuService), 'showContextMenu').callsFake(delegate => {
			const menuDelegate = delegate as IContextMenuMenuDelegate;
			const contextKeyService = menuDelegate.contextKeyService!;
			observed = {
				arg: menuDelegate.menuActionOptions?.arg,
				folder: contextKeyService.getContextKeyValue('explorerResourceIsFolder'),
				root: contextKeyService.getContextKeyValue('explorerResourceIsRoot'),
			};
		});

		const row = contextViewService.getContextViewElement().querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 12, clientY: 34 }));
		await timeout(0);

		assert.deepStrictEqual(observed, { arg: folder, folder: true, root: false });
	});


});
