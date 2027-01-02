/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { toAction } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { AccesibleViewContentProvider, AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, ExtensionContentProvider, IAccessibleViewContentProvider } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { shouldSynchronizeModel } from '../../../../../editor/common/model.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { CommonFindController, StartFindAction } from '../../../../../editor/contrib/find/browser/findController.js';
import { IMenu, IMenuService } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { IContextViewDelegate, IContextViewService, IOpenContextView } from '../../../../../platform/contextview/browser/contextView.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { AccessibleView } from '../../browser/accessibleView.js';

suite('AccessibleView', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('issue #354218: the Find widget leaves the first-line match fully visible', async () => {
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
		const searchString = '龭唉𫓧㎎G㐁AⅷC\uE039D丂~荳鿍龨八超㎞HI㑃㑄BCおかOP\uE086cd丳乣y𬟽';
		accessibleView.show(disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View },
			() => `Example file name: ${searchString}.txt`,
			() => { },
			'test.verbosity'
		)));
		await timeout(0);

		const editor = accessibleView.editorWidget;
		await instantiationService.invokeFunction(accessor => StartFindAction.runEditorCommand(accessor, editor, undefined));
		const controller = CommonFindController.get(editor)!;
		controller.getState().change({ searchString }, true);
		await timeout(0);
		editor.render(true);

		const widget = editor.getDomNode()!.querySelector<HTMLElement>('.find-widget.visible')!;
		const selection = editor.getSelection()!;
		const matchTop = editor.getScrolledVisiblePosition(selection.getStartPosition())!.top;
		const widgetBottom = widget.offsetTop + widget.offsetHeight;
		const match = editor.getModel()!.getValueInRange(selection);
		controller.closeFindWidget();
		instantiationService.get(IContextViewService).hideContextView();

		assert.strictEqual(match, searchString);
		assert.ok(matchTop >= widgetBottom, `Match starts at ${matchTop}px, but Find extends to ${widgetBottom}px`);
	});

	for (const hasLinks of [false, true]) {
		test(`notification help describes links conditionally (links: ${hasLinks})`, async () => {
			const contextViewService = new RenderingContextViewService();
			const instantiationService = workbenchInstantiationService({}, disposables);
			instantiationService.stub(IContextViewService, contextViewService);
			instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
			const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
			const show = spy(accessibleView, 'show');
			disposables.add(toDisposable(() => show.restore()));
			const modelService = instantiationService.get(IModelService);
			disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
			const provider = disposables.add(new AccessibleContentProvider(
				AccessibleViewProviderId.Notification,
				{ type: AccessibleViewType.View },
				() => 'Synthetic notification',
				() => { },
				'test.verbosity',
				undefined,
				hasLinks ? [toAction({ id: 'notification.link.0', label: 'Learn More', run: () => { } })] : [],
			));

			accessibleView.show(provider);
			accessibleView.showAccessibleViewHelp();
			await timeout(0);

			assert.ok(accessibleView.editorWidget.getValue().includes('If a notification contains links, they are available in the toolbar.'));
			const helpProvider = show.lastCall.args[0];
			assert.ok(helpProvider);
			disposables.add(helpProvider);
			helpProvider.onClose();
			await timeout(0);
			contextViewService.hideContextView();
		});
	}

	test('disposes toolbar menus when they are replaced and when the view is disposed', () => {
		let disposeCount = 0;
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
			override createMenu(): IMenu {
				return new class extends mock<IMenu>() {
					override readonly onDidChange = Event.None;
					override getActions() { return []; }
					override dispose() { disposeCount++; }
				};
			}
		});

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const updateToolbar = (accessibleView as unknown as { _updateToolbar(): void })._updateToolbar.bind(accessibleView);

		updateToolbar();
		updateToolbar();
		assert.strictEqual(disposeCount, 1);

		accessibleView.dispose();
		assert.strictEqual(disposeCount, 2);
	});

	test('disposes the toolbar menu when the context view hides', () => {
		let disposeCount = 0;
		let delegate: IContextViewDelegate | undefined;
		const contextViewService = new class extends mock<IContextViewService>() {
			override showContextView(contextViewDelegate: IContextViewDelegate): IOpenContextView {
				delegate = contextViewDelegate;
				return { close: () => this.hideContextView() };
			}

			override hideContextView(): void {
				delegate?.onHide?.();
				delegate = undefined;
			}
		};
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
			override createMenu(): IMenu {
				return new class extends mock<IMenu>() {
					override readonly onDidChange = Event.None;
					override getActions() { return []; }
					override dispose() { disposeCount++; }
				};
			}
		});

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const provider = disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View },
			() => 'content',
			() => { },
			'test.verbosity'
		));

		const updateToolbar = (accessibleView as unknown as { _updateToolbar(): void })._updateToolbar.bind(accessibleView);
		updateToolbar();

		accessibleView.show(provider, undefined, true);
		assert.strictEqual(disposeCount, 0);

		contextViewService.hideContextView();
		assert.strictEqual(disposeCount, 1);

		accessibleView.dispose();
		assert.strictEqual(disposeCount, 1);
	});

	test('releases provider listeners when the context view hides', () => {
		let delegate: IContextViewDelegate | undefined;
		const contextViewService = new class extends mock<IContextViewService>() {
			override showContextView(contextViewDelegate: IContextViewDelegate): IOpenContextView {
				delegate?.onHide?.();
				delegate = contextViewDelegate;
				return { close: () => this.hideContextView() };
			}

			override hideContextView(): void {
				delegate?.onHide?.();
				delegate = undefined;
			}
		};
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);

		let listenerCount = 0;
		const onDidChangeContent = disposables.add(new Emitter<void>());
		const countingEvent: Event<void> = listener => {
			listenerCount++;
			const listenerDisposable = onDidChangeContent.event(listener);
			return toDisposable(() => {
				listenerCount--;
				listenerDisposable.dispose();
			});
		};
		const provider = disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View },
			() => 'content',
			() => { },
			'test.verbosity',
			undefined,
			undefined,
			undefined,
			undefined,
			countingEvent
		));

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const counts: number[] = [];
		accessibleView.show(provider, undefined, true);
		counts.push(listenerCount);
		accessibleView.show(provider, undefined, true);
		counts.push(listenerCount);
		contextViewService.hideContextView();
		counts.push(listenerCount);

		assert.deepStrictEqual(counts, [1, 1, 0]);
	});

	test('forgets a directly implemented last provider when it requests to be cleared', () => {
		let showCount = 0;
		let delegate: IContextViewDelegate | undefined;
		const contextViewService = new class extends mock<IContextViewService>() {
			override showContextView(contextViewDelegate: IContextViewDelegate): IOpenContextView {
				showCount++;
				delegate = contextViewDelegate;
				return { close: () => this.hideContextView() };
			}

			override hideContextView(): void {
				delegate?.onHide?.();
				delegate = undefined;
			}
		};
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);

		const onDidRequestClearLastProvider = disposables.add(new Emitter<AccessibleViewProviderId>());
		const provider: IAccessibleViewContentProvider = {
			id: AccessibleViewProviderId.Terminal,
			options: { type: AccessibleViewType.View, id: AccessibleViewProviderId.Terminal },
			verbositySettingKey: 'test.verbosity',
			provideContent: () => 'content',
			onClose: () => { },
			onDidRequestClearLastProvider: onDidRequestClearLastProvider.event,
			dispose: () => { },
		};

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		accessibleView.show(provider as AccesibleViewContentProvider, undefined, true);
		contextViewService.hideContextView();
		accessibleView.showLastProvider(AccessibleViewProviderId.Terminal);
		const showsBeforeClear = showCount;

		onDidRequestClearLastProvider.fire(AccessibleViewProviderId.Terminal);
		accessibleView.showLastProvider(AccessibleViewProviderId.Terminal);

		assert.deepStrictEqual({ showsBeforeClear, showsAfterClear: showCount }, { showsBeforeClear: 2, showsAfterClear: 2 });
	});

	test('recreates onOpen resources for re-shown providers and providers restored from help', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));

		const closeEvent = disposables.add(new Emitter<void>());
		let calls = 0;
		const provider = disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Notification,
			{ type: AccessibleViewType.View },
			() => 'Synthetic notification',
			() => { },
			'test.verbosity',
			() => closeEvent.event(() => calls++)
		));
		const counts: number[] = [];
		accessibleView.show(provider);
		closeEvent.fire();
		counts.push(calls);
		accessibleView.show(provider);
		closeEvent.fire();
		counts.push(calls);
		accessibleView.showAccessibleViewHelp();
		await timeout(0);
		closeEvent.fire();
		counts.push(calls);
		const helpProvider = disposables.add((accessibleView as unknown as { _currentProvider: AccesibleViewContentProvider })._currentProvider);
		helpProvider.onClose();
		await timeout(0);
		closeEvent.fire();
		counts.push(calls);
		contextViewService.hideContextView();
		closeEvent.fire();
		counts.push(calls);

		assert.deepStrictEqual(counts, [1, 2, 2, 3, 3]);
	});

	test('does not wrap a provider again each time it is restored from help', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
		const getCurrentProvider = () => (accessibleView as unknown as { _currentProvider: AccessibleContentProvider })._currentProvider;

		const disposedOnProvider: boolean[] = [];
		const provider = new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View },
			function provideContent() { return 'content'; },
			() => { },
			'test.verbosity',
		);
		provider.onDispose = function onDispose(this: unknown) { disposedOnProvider.push(this === provider); };
		accessibleView.show(provider);
		const names: (string | undefined)[][] = [];
		for (let i = 0; i < 3; i++) {
			accessibleView.showAccessibleViewHelp();
			await timeout(0);
			getCurrentProvider().onClose();
			await timeout(0);
			const { provideContent, onDispose } = getCurrentProvider();
			names.push([provideContent.name, onDispose?.name]);
		}
		contextViewService.hideContextView();

		// Binding a bound function again adds another 'bound' to its name
		assert.deepStrictEqual({ names, disposedOnProvider }, {
			names: Array(3).fill(['bound provideContent', 'bound onDispose']),
			disposedOnProvider: [true],
		});
	});

	test('releases the listeners of every render when the view hides', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());

		const onDidChangeContent = disposables.add(new Emitter<void>());
		const provider = disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View },
			() => 'content',
			() => { },
			'test.verbosity',
			undefined,
			undefined,
			undefined,
			undefined,
			onDidChangeContent.event
		));

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
		const onKeyDown = (accessibleView.editorWidget as unknown as { _onKeyDown: { _size: number } })._onKeyDown;
		// Attach the text model first, editor contributions add their own listeners when it's attached
		accessibleView.show(provider, undefined, true);
		await timeout(0);
		contextViewService.hideContextView();
		const baseline = onKeyDown._size;

		accessibleView.show(provider, undefined, true);
		onDidChangeContent.fire();
		onDidChangeContent.fire();
		await timeout(0);
		const addedWhileShown = onKeyDown._size - baseline;
		contextViewService.hideContextView();
		await timeout(0);

		assert.deepStrictEqual({ addedWhileShown, addedAfterHide: onKeyDown._size - baseline }, { addedWhileShown: 1, addedAfterHide: 0 });
	});

	test('a last provider restored from accessibility help still honors clear requests', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());

		const onDidRequestClearLastProvider = disposables.add(new Emitter<AccessibleViewProviderId>());
		const provider: IAccessibleViewContentProvider = {
			id: AccessibleViewProviderId.Terminal,
			options: { type: AccessibleViewType.View, id: AccessibleViewProviderId.Terminal },
			verbositySettingKey: 'test.verbosity',
			provideContent: () => 'content',
			onClose: () => { },
			onDidRequestClearLastProvider: onDidRequestClearLastProvider.event,
			dispose: () => { },
		};

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
		accessibleView.show(provider as AccesibleViewContentProvider, undefined, true);
		// Accessibility help shows a copy of the current provider again once it closes
		const restoredProvider = disposables.add((accessibleView as unknown as { _updateLastProvider(): AccesibleViewContentProvider })._updateLastProvider());
		contextViewService.hideContextView();
		accessibleView.show(restoredProvider, undefined, true);
		await timeout(0);
		contextViewService.hideContextView();
		const showsBeforeClear = contextViewService.showCount;

		onDidRequestClearLastProvider.fire(AccessibleViewProviderId.Terminal);
		accessibleView.showLastProvider(AccessibleViewProviderId.Terminal);

		assert.deepStrictEqual({ showsBeforeClear, showsAfterClear: contextViewService.showCount }, { showsBeforeClear: 2, showsAfterClear: 2 });
	});

	test('does not restore a provider that requested to be cleared while accessibility help was open', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());

		const onDidRequestClearLastProvider = disposables.add(new Emitter<AccessibleViewProviderId>());
		const provider: IAccessibleViewContentProvider = {
			id: AccessibleViewProviderId.Terminal,
			options: { type: AccessibleViewType.View, id: AccessibleViewProviderId.Terminal },
			verbositySettingKey: 'test.verbosity',
			provideContent: () => 'content',
			onClose: () => { },
			onDidRequestClearLastProvider: onDidRequestClearLastProvider.event,
			dispose: () => { },
		};

		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));
		accessibleView.show(provider as AccesibleViewContentProvider, undefined, true);
		accessibleView.showAccessibleViewHelp();
		await timeout(0);
		const helpProvider = disposables.add((accessibleView as unknown as { _currentProvider: AccesibleViewContentProvider })._currentProvider);
		const showsWithHelp = contextViewService.showCount;

		onDidRequestClearLastProvider.fire(AccessibleViewProviderId.Terminal);
		helpProvider.onClose();
		await timeout(0);
		accessibleView.showLastProvider(AccessibleViewProviderId.Terminal);

		assert.deepStrictEqual({ showsWithHelp, showsAfterHelpClosed: contextViewService.showCount }, { showsWithHelp: 2, showsAfterHelpClosed: 2 });
	});

	test('opens a link with Enter and shares its text with extensions, unless the content is untrusted', async () => {
		const contextViewService = new RenderingContextViewService();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IContextViewService, contextViewService);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const executed: string[] = [];
		instantiationService.stub(ICommandService, {
			...NullCommandService,
			executeCommand: async (id: string) => {
				executed.push(id);
				return undefined;
			},
		});
		const accessibleView = disposables.add(instantiationService.createInstance(AccessibleView));
		const modelService = instantiationService.get(IModelService);
		disposables.add(toDisposable(() => modelService.getModels().forEach(model => model.dispose())));

		const show = (untrustedContent: boolean, content: string) => accessibleView.show(disposables.add(new AccessibleContentProvider(
			AccessibleViewProviderId.Editor,
			{ type: AccessibleViewType.View, untrustedContent },
			() => content,
			() => { },
			'test.verbosity'
		)));
		// This provider's ID only looks like the marker for untrusted content. Its model must not become the model of untrusted content.
		accessibleView.show(disposables.add(new ExtensionContentProvider(`${AccessibleViewProviderId.Editor}-untrusted`, { type: AccessibleViewType.Help }, () => 'help', () => { })));
		await timeout(0);
		contextViewService.hideContextView();

		const results = [];
		for (const untrustedContent of [false, true, false]) {
			show(untrustedContent, '[Run](command:workbench.action.terminal.new)');
			await timeout(0);
			executed.length = 0;
			const editor = accessibleView.editorWidget.getDomNode()!;
			const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
			Object.defineProperty(enter, 'keyCode', { get: () => 13 });
			(editor.querySelector('.native-edit-context') ?? editor.querySelector('textarea'))!.dispatchEvent(enter);
			results.push({
				untrustedContent,
				detectsLinks: accessibleView.editorWidget.getOption(EditorOption.links),
				synchronizedToExtensions: shouldSynchronizeModel(accessibleView.editorWidget.getModel()!),
				executed: [...executed],
			});
			contextViewService.hideContextView();
		}

		// A render that is replaced before it finishes must not put the newer, untrusted text into its own model.
		show(false, 'trusted text');
		show(true, 'untrusted text');
		await timeout(0);
		const replacedRender = {
			shown: accessibleView.editorWidget.getModel()!.getValue().includes('untrusted text'),
			readableByExtensions: modelService.getModels().some(model => shouldSynchronizeModel(model) && model.getValue().includes('untrusted text')),
		};
		contextViewService.hideContextView();

		assert.deepStrictEqual({ results, replacedRender }, {
			results: [
				{ untrustedContent: false, detectsLinks: true, synchronizedToExtensions: true, executed: ['editor.action.openLink'] },
				{ untrustedContent: true, detectsLinks: false, synchronizedToExtensions: false, executed: [] },
				{ untrustedContent: false, detectsLinks: true, synchronizedToExtensions: true, executed: ['editor.action.openLink'] },
			],
			replacedRender: { shown: true, readableByExtensions: false },
		});
	});
});

/**
 * Renders into a detached container and disposes the render result on hide, like the real context view.
 */
class RenderingContextViewService extends mock<IContextViewService>() {
	showCount = 0;
	private _delegate: IContextViewDelegate | undefined;
	private _rendered: IDisposable | undefined;

	override showContextView(delegate: IContextViewDelegate): IOpenContextView {
		this.hideContextView();
		this.showCount++;
		this._delegate = delegate;
		this._rendered = delegate.render(document.createElement('div')) ?? undefined;
		return { close: () => this.hideContextView() };
	}

	override hideContextView(): void {
		const delegate = this._delegate;
		const rendered = this._rendered;
		this._delegate = undefined;
		this._rendered = undefined;
		delegate?.onHide?.();
		rendered?.dispose();
	}
}
