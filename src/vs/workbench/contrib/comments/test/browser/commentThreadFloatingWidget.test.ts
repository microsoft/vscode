/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import * as dom from '../../../../../base/browser/dom.js';
import { Menu } from '../../../../../base/browser/ui/menu/menu.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { installFakeRunWhenIdle } from '../../../../../base/common/async.js';
import { Event as VSCodeEvent, ValueWithChangeEvent } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { RefCounted } from '../../../../../editor/browser/widget/diffEditor/utils.js';
import { CompressedVirtualizedScrollView } from '../../../../../editor/browser/widget/multiDiffEditor/compressedVirtualizedScrollView.js';
import { DiffItemSource, IDocumentDiffItem } from '../../../../../editor/browser/widget/multiDiffEditor/model.js';
import { MultiDiffEditorWidget } from '../../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import { IWorkbenchUIElementFactory } from '../../../../../editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { Comment, CommentThread, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel, instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IActionViewItemService, NullActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { emptyProgressRunner, IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { defaultMenuStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { TestMenuService } from '../../../../test/browser/workbenchTestServices.js';
import { CommentMenus } from '../../browser/commentMenus.js';
import { ICommentService } from '../../browser/commentService.js';
import { CommentThreadConnector } from '../../browser/commentThreadConnector.js';
import { ICommentThreadFloatingWidgetHost, ReviewFloatingWidget } from '../../browser/commentThreadFloatingWidget.js';
import { computeFloatingWidgetPlacement, FloatingWidgetSizeModel, getCenteredTop, getConnectorPath, getConnectorPoints, getDefaultFloatingWidgetWidth, getPlacementBesideLines, getRevealScrollTop, getRowsOutlinePath, getViewZoneOffset, getWidthBesideCode, IFloatingWidgetPlacementRequest, IRect, isInTheWayOf, shouldDockFloatingWidgets } from '../../browser/commentThreadFloatingWidgetLayout.js';
import { FloatingWidgetDockZone, FloatingWidgetRoom } from '../../browser/commentThreadFloatingWidgetRoom.js';
import { SimpleCommentEditor } from '../../browser/simpleCommentEditor.js';
import '../../browser/media/review.css';
import '../../../../browser/media/style.css';

suite('Comment thread floating widget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Creates an editor with a view, which view zones need, in the given container.
	 */
	function createEditor(disposables: Pick<DisposableStore, 'add'>, container: HTMLElement, text: string, height: number): ICodeEditor {
		const editor = disposables.add(createCodeEditorServices(disposables).createInstance(CodeEditorWidget, container, { dimension: { width: 400, height }, lineHeight: 20 }, { contributions: [] }));
		editor.setModel(disposables.add(createTextModel(text)));
		return editor;
	}

	/**
	 * Options for {@link createFloatingWidget}.
	 */
	interface IFloatingWidgetOptions {
		readonly editorSize?: dom.IDimension;
		/**
		 * Shows the editor in a multi diff view of the given height, which shows part of the editor and makes room for
		 * the widget below the editor's content.
		 */
		readonly viewHeight?: number;
		/**
		 * Shows the thread in the modified editor of a real multi diff editor of the given size, for a file with the given
		 * original text, and the text of the options as its modified text.
		 */
		readonly multiDiffEditor?: { readonly size: dom.IDimension; readonly originalText: string };
		readonly text?: string;
		/** The code that the thread is about, which a thread for the whole file has none of. */
		readonly range?: IRange;
		/** Lets the thread be replied to. The test writes the reply in the returned model. */
		readonly canReply?: boolean;
	}

	/**
	 * Displays a real floating widget for a thread with the given comments.
	 */
	async function createFloatingWidget(comments: Comment[] = [], commentService: Partial<ICommentService> = {}, contextMenuService: Partial<IContextMenuService> = {}, options: IFloatingWidgetOptions = {}) {
		const container = dom.append(mainWindow.document.body, dom.$('div'));
		container.classList.add('monaco-workbench');
		container.style.setProperty('--vscode-focusBorder', 'rgb(0, 120, 212)');
		container.style.setProperty('--vscode-editorWidget-border', 'rgb(85, 85, 85)');
		container.style.setProperty('--vscode-strokeThickness', '1px');
		store.add(toDisposable(() => container.remove()));
		const instantiationService = createCodeEditorServices(store);
		instantiationService.stub(IMenuService, new TestMenuService());
		instantiationService.stub(IContextMenuService, contextMenuService);
		const menus = store.add(instantiationService.createInstance(CommentMenus));
		instantiationService.stub(ICommentService, {
			getCommentMenus: () => menus,
			getCommentController: () => undefined,
			setCurrentCommentThread: () => { },
			setActiveEditingCommentThread: () => { },
			setActiveCommentAndThread: async () => { },
			hasReactionHandler: () => false,
			...commentService,
		});
		const replyModel = store.add(createTextModel(''));
		// The reply's comment editor is a plain editor, which is moved into the reply once the reply is created.
		const replyEditor = options.canReply ? store.add(instantiationService.createInstance(CodeEditorWidget, dom.$('div'), {}, { contributions: [] })) : undefined;
		if (replyEditor) {
			instantiationService.stubInstance(SimpleCommentEditor, replyEditor);
			instantiationService.stub(ITextModelService, {
				createModelReference: async () => ({
					object: new class extends mock<IResolvedTextEditorModel>() {
						override readonly textEditorModel = replyModel;
					},
					dispose: () => { }
				})
			});
		}
		const view = options.viewHeight !== undefined ? dom.append(container, dom.$('.multiDiffEditor')) : undefined;
		if (view) {
			view.style.height = `${options.viewHeight}px`;
			view.style.overflow = 'hidden';
		}
		let editor: ICodeEditor;
		if (options.multiDiffEditor) {
			editor = await createMultiDiffEditor(instantiationService, container, options.multiDiffEditor.originalText, options.text ?? 'example', options.multiDiffEditor.size);
		} else {
			editor = store.add(instantiationService.createInstance(CodeEditorWidget, view ?? container, { dimension: options.editorSize ?? { width: 1200, height: 600 }, lineHeight: 20 }, { contributions: [] }));
			editor.setModel(store.add(createTextModel(options.text ?? 'example')));
		}
		const thread = new class extends mock<CommentThread<IRange>>() {
			override readonly onDidChangeComments = VSCodeEvent.None;
			override readonly onDidChangeCanReply = VSCodeEvent.None;
			override readonly onDidChangeLabel = VSCodeEvent.None;
			override readonly onDidChangeCollapsibleState = VSCodeEvent.None;
			override readonly onDidChangeState = VSCodeEvent.None;
			override readonly onDidChangeInput = VSCodeEvent.None;
			override readonly initialCollapsibleState = CommentThreadCollapsibleState.Expanded;
			override collapsibleState = CommentThreadCollapsibleState.Expanded;
			override readonly comments = comments;
			override readonly canReply = !!options.canReply;
			override readonly range = options.range;
			override readonly resource = editor.getModel()!.uri.toString();
			override isDocumentCommentThread(): this is CommentThread<IRange> { return true; }
		}();
		// The room asks for the widget's area when it makes room for it, at an animation frame after the widget is shown.
		const room = view || options.multiDiffEditor ? store.add(new FloatingWidgetRoom(editor, () => [widget.getDocumentRect()])) : undefined;
		const host: ICommentThreadFloatingWidgetHost = {
			getLayout: () => undefined,
			setLayout: () => { },
			getLastChosenSize: () => ({}),
			setLastChosenSize: () => { },
			addWidget: () => toDisposable(() => { }),
			getOtherWidgets: () => [],
			getRoom: () => room,
		};
		const widget = store.add(instantiationService.createInstance(ReviewFloatingWidget, editor, 'test', thread, undefined, undefined, host));
		await widget.display(options.range, false);
		if (replyEditor) {
			// The reply of a thread with comments starts out collapsed, which hides its comment editor.
			container.querySelector('.comment-form')!.prepend(replyEditor.getContainerDomNode());
		}
		return { container, widget, editor, replyModel };
	}

	/**
	 * Shows a file in the inline view of a real multi diff editor of the given size, and returns the editor of its
	 * modified text.
	 */
	async function createMultiDiffEditor(instantiationService: TestInstantiationService, container: HTMLElement, originalText: string, modifiedText: string, size: dom.IDimension): Promise<ICodeEditor> {
		// Unlike test editors, the editors of a multi diff editor have every registered editor contribution, and create
		// most of them when the window is idle. A run of all test files registers contributions that need services that
		// this test does not provide.
		store.add(installFakeRunWhenIdle(() => Disposable.None));
		instantiationService.stub(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() { }());
		instantiationService.stub(IActionViewItemService, new NullActionViewItemService());
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override show() { return emptyProgressRunner; }
		}());
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		const original = instantiateTextModel(instantiationService, originalText, undefined, undefined, URI.parse('inmemory://original/file.js'));
		const modified = instantiateTextModel(instantiationService, modifiedText, undefined, undefined, URI.parse('inmemory://modified/file.js'));
		const document = store.add(RefCounted.createOfNonDisposable<IDocumentDiffItem>({
			original: new DiffItemSource(original.uri, original),
			modified: new DiffItemSource(modified.uri, modified),
		}, { dispose() { } }));
		// Like an editor pane, the element that the multi diff editor is shown in has the size it's laid out at.
		const host = dom.append(container, dom.$('div'));
		host.style.width = `${size.width}px`;
		host.style.height = `${size.height}px`;
		const multiDiffEditor = instantiationService.createInstance(MultiDiffEditorWidget, host, {} satisfies IWorkbenchUIElementFactory, { variant: 'noCardsNonCompact' });
		multiDiffEditor.setRenderSideBySide(false);
		multiDiffEditor.layout(new dom.Dimension(size.width, size.height));
		const viewModel = multiDiffEditor.createViewModel({ documents: new ValueWithChangeEvent<readonly RefCounted<IDocumentDiffItem>[]>([document]) });
		// The diff editors release the models once the multi diff editor no longer shows them.
		store.add(toDisposable(() => {
			multiDiffEditor.setViewModel(undefined);
			multiDiffEditor.dispose();
			viewModel.dispose();
			original.dispose();
			modified.dispose();
		}));
		const [item] = await waitForState(viewModel.items, items => items.length === 1);
		await waitForState(item.diffEditorViewModel.isDiffUpToDate, isUpToDate => isUpToDate);
		multiDiffEditor.setViewModel(viewModel);
		await waitForState(multiDiffEditor.getLayoutDebugState(), state => state.items[0]?.hasTemplate === true);
		return multiDiffEditor.tryGetCodeEditor(modified.uri)!.editor;
	}

	/**
	 * Waits, a frame at a time, for the widget and its reply to stop moving and resizing, which they do as the browser
	 * renders and the resize observers report the changes. The widget resizes to a change that a resize observer
	 * reports at the next frame, so it has settled once it hasn't changed for two frames.
	 * @returns Whether they settled within a few frames.
	 */
	async function waitForWidgetToSettle(card: HTMLElement): Promise<boolean> {
		const measure = () => JSON.stringify([card.getBoundingClientRect(), card.querySelector('.comment-form .monaco-editor')?.getBoundingClientRect()]);
		let previous = measure();
		let unchangedFrames = 0;
		for (let frame = 0; frame < 10; frame++) {
			// The resize observers report the changes after the animation frame callbacks, so the widget is measured after the frame.
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.setTimeout(resolve, 0)));
			const current = measure();
			unchangedFrames = current === previous ? unchangedFrames + 1 : 0;
			if (unchangedFrames === 2) {
				return true;
			}
			previous = current;
		}
		return false;
	}

	suite('drag focus', () => {
		test('focuses the dragged card without stealing focus from its controls', async () => {
			const { container, widget } = await createFloatingWidget();
			const card = container.querySelector<HTMLElement>('.comment-thread-floating-widget')!;
			card.style.setProperty('--comment-thread-state-color', 'rgb(85, 85, 85)');
			const header = card.querySelector<HTMLElement>('.head')!;
			const body = card.querySelector<HTMLElement>('.comments-container')!;
			const action = card.querySelector<HTMLElement>('.review-actions .action-item')!;
			const control = dom.append(body, dom.$('button'));
			// This focus-only control must not change the card's measured content height.
			control.style.position = 'absolute';
			const outside = dom.append(mainWindow.document.body, dom.$('button'));
			store.add(toDisposable(() => outside.remove()));

			const pointerDown = (target: HTMLElement, button: number) => target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button, buttons: button === 0 ? 1 : 2, pointerId: 1 }));
			const pointerUp = () => header.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
			const canAssertFocusExit = mainWindow.document.hasFocus();
			outside.focus();
			pointerDown(header, 2);
			const secondaryPreservesFocus = mainWindow.document.activeElement === outside;
			pointerDown(action, 0);
			const actionPreservesFocus = mainWindow.document.activeElement === outside;
			pointerDown(header, 0);
			const focusBoundary = () => ({
				frame: mainWindow.getComputedStyle(card).borderColor,
				bodyOutline: mainWindow.getComputedStyle(body).outlineStyle,
			});
			const duringDrag = { focused: mainWindow.document.activeElement === body, active: !!container.querySelector('.comment-thread-floating-connector.active'), dragging: card.classList.contains('dragging'), boundary: focusBoundary() };
			const initialTop = widget.getDocumentRect()!.top;
			header.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, buttons: 1, pointerId: 1, clientY: 40 }));
			const moved = widget.getDocumentRect()!.top > initialTop;
			pointerUp();
			const afterDrag = { focused: mainWindow.document.activeElement === body, dragging: card.classList.contains('dragging'), boundary: focusBoundary() };
			control.focus();
			pointerDown(header, 0);
			const preservesControlFocus = mainWindow.document.activeElement === control;
			pointerUp();
			outside.focus();
			await new Promise<void>(resolve => mainWindow.setTimeout(resolve, 0));
			const inactiveAfterBlur = canAssertFocusExit ? !container.querySelector('.comment-thread-floating-connector.active') : undefined;

			assert.deepStrictEqual({ secondaryPreservesFocus, actionPreservesFocus, duringDrag, moved, afterDrag, preservesControlFocus, inactiveAfterBlur, blurredBoundary: focusBoundary() }, {
				secondaryPreservesFocus: true,
				actionPreservesFocus: true,
				duringDrag: { focused: true, active: true, dragging: true, boundary: { frame: 'rgb(0, 120, 212)', bodyOutline: 'none' } },
				moved: true,
				afterDrag: { focused: true, dragging: false, boundary: { frame: 'rgb(0, 120, 212)', bodyOutline: 'none' } },
				preservesControlFocus: true,
				inactiveAfterBlur: canAssertFocusExit ? true : undefined,
				blurredBoundary: { frame: 'rgb(85, 85, 85)', bodyOutline: 'none' },
			});
		});
	});

	suite('reaction picker', () => {
		test('precedes the message actions in tab order when there are no reactions', async () => {
			const comment: Comment = { uniqueIdInThread: 1, body: 'Looks good', userName: 'Reviewer' };
			const { container } = await createFloatingWidget([comment], { hasReactionHandler: () => true });
			const message = container.querySelector<HTMLElement>('.review-comment')!;
			const picker = message.querySelector<HTMLElement>('.toolbar-toggle-pickReactions')!;
			const actions = message.querySelector<HTMLElement>('.comment-actions')!;

			assert.deepStrictEqual({
				titleOrder: [...message.querySelector('.comment-title')!.children].map(child => child.className),
				pickerBeforeActions: !!(picker.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING),
				pickerLeftOfActions: picker.getBoundingClientRect().right <= actions.getBoundingClientRect().left,
			}, {
				titleOrder: ['', 'comment-reactions picker-only', 'comment-actions'],
				pickerBeforeActions: true,
				pickerLeftOfActions: true,
			});
		});

		test('sizes its menu to the emoji', async () => {
			const comment: Comment = { uniqueIdInThread: 1, body: 'Looks good', userName: 'Reviewer', commentReactions: [{ label: '👍', count: 0, hasReacted: false }, { label: '🎉', count: 0, hasReacted: false }] };
			const menuDelegates: (IContextMenuDelegate | IContextMenuMenuDelegate)[] = [];
			const { container } = await createFloatingWidget([comment], { hasReactionHandler: () => true }, { showContextMenu: delegate => menuDelegates.push(delegate) });
			container.querySelector<HTMLElement>('.toolbar-toggle-pickReactions')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
			const delegate = menuDelegates[0];
			assert.ok(delegate.getActions);
			const menuContainer = dom.append(container, dom.$('.context-view'));
			menuContainer.classList.add(...delegate.getMenuClassName!().split(' '));
			menuContainer.style.position = 'absolute';
			const menu = store.add(new Menu(menuContainer, delegate.getActions(), {}, defaultMenuStyles));

			assert.deepStrictEqual({
				labels: [...menu.getContainer().querySelectorAll('.action-label')].map(label => label.textContent),
				fitsEmoji: menu.getContainer().getBoundingClientRect().width < 60,
			}, {
				labels: ['👍', '🎉'],
				fitsEmoji: true,
			});
		});
	});

	suite('growing reply', () => {
		const comment: Comment = { uniqueIdInThread: 1, body: 'Looks good', userName: 'Reviewer' };
		const text = Array.from({ length: 40 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n');

		/**
		 * Expands the reply of the widget, writes a reply of the given number of lines in it, and measures how far the
		 * widget is from the edges of the part of the editor that is in view, and the reply's comment editor, once they
		 * settled. Like the user, it expands and writes the reply in frames after the widget is shown, once the browser
		 * reported the size of the widget's content, so that the widget's growth is reported as a change of that size.
		 */
		async function writeReply(container: HTMLElement, editor: ICodeEditor, replyModel: ITextModel, lineCount: number) {
			const card = container.querySelector<HTMLElement>('.comment-thread-floating-widget')!;
			await waitForWidgetToSettle(card);
			card.querySelector<HTMLElement>('.review-thread-reply-button')!.click();
			await waitForWidgetToSettle(card);
			replyModel.setValue(Array(lineCount).fill('Reply').join('\n'));
			const settled = await waitForWidgetToSettle(card);
			// The multi diff view that an editor is shown in shows part of the editor.
			const viewRect = (container.querySelector('.multiDiffEditor') ?? editor.getDomNode()!).getBoundingClientRect();
			const cardRect = card.getBoundingClientRect();
			const replyRect = card.querySelector('.comment-form .monaco-editor')!.getBoundingClientRect();
			return {
				settled,
				docked: card.classList.contains('docked'),
				marginAbove: Math.round(cardRect.top - viewRect.top),
				marginBelow: Math.round(viewRect.bottom - cardRect.bottom),
				bottomInView: cardRect.bottom <= viewRect.bottom,
				replyInCard: replyRect.top >= cardRect.top && replyRect.bottom <= cardRect.bottom,
				replyHeight: replyRect.height,
			};
		}

		test('moves a floating widget up, and limits its reply, to keep the reply in a short editor', async () => {
			const { container, editor, replyModel } = await createFloatingWidget([comment], {}, {}, { editorSize: { width: 1200, height: 300 }, text, range: new Range(10, 1, 10, 1), canReply: true });
			const { settled, docked, marginAbove, marginBelow, replyInCard } = await writeReply(container, editor, replyModel, 30);

			assert.deepStrictEqual({ settled, docked, marginAbove, marginBelow, replyInCard }, { settled: true, docked: false, marginAbove: 8, marginBelow: 8, replyInCard: true });
		});

		test('settles once its reply is limited, in a multi diff view that is a fraction of a pixel tall', async () => {
			const { container, editor, replyModel } = await createFloatingWidget([comment], {}, {}, { editorSize: { width: 1200, height: 900 }, viewHeight: 300.6, text, range: new Range(10, 1, 10, 1), canReply: true });
			const { settled, replyInCard, replyHeight } = await writeReply(container, editor, replyModel, 30);

			assert.deepStrictEqual({ settled, replyInCard, wholePixels: Number.isInteger(replyHeight) }, { settled: true, replyInCard: true, wholePixels: true });
		});

		test('scrolls the editor down to show a docked widget as its reply grows past the bottom of the editor', async () => {
			const { container, editor, replyModel } = await createFloatingWidget([comment], {}, {}, { editorSize: { width: 400, height: 300 }, text, range: new Range(3, 1, 3, 1), canReply: true });
			const scrollTop = editor.getScrollTop();
			const { settled, docked, marginBelow, replyInCard } = await writeReply(container, editor, replyModel, 6);

			assert.deepStrictEqual({ settled, docked, scrolled: editor.getScrollTop() > scrollTop, marginBelow, replyInCard }, { settled: true, docked: true, scrolled: true, marginBelow: 8, replyInCard: true });
		});

		test('scrolls a multi diff editor down to show a docked widget as its reply grows past the end of the last file', async () => {
			const { container, editor, replyModel } = await createFloatingWidget([comment], {}, {}, { multiDiffEditor: { size: { width: 400, height: 300 }, originalText: 'one\ntwo\nthree' }, text: 'one\n2\nthree', range: new Range(3, 1, 3, 1), canReply: true });
			// The multi diff editor's scroll range can end a fraction of a pixel short of the editor's content, so the widget
			// is checked to be in view rather than at its margin from the bottom of the view.
			const { settled, docked, bottomInView, replyInCard } = await writeReply(container, editor, replyModel, 8);

			assert.deepStrictEqual({ settled, docked, bottomInView, replyInCard }, { settled: true, docked: true, bottomInView: true, replyInCard: true });
		});
	});

	suite('content size', () => {
		test('shrinks to its comments once a long comment is collapsed', async () => {
			const comment: Comment = { uniqueIdInThread: 1, body: Array.from({ length: 20 }, (_, index) => `Paragraph ${index + 1}`).join('\n\n'), userName: 'Reviewer' };
			const { container } = await createFloatingWidget([comment], {}, {}, { editorSize: { width: 1200, height: 900 }, text: 'example', range: new Range(1, 1, 1, 1) });
			const card = container.querySelector<HTMLElement>('.comment-thread-floating-widget')!;
			await waitForWidgetToSettle(card);
			const expandedHeight = card.getBoundingClientRect().height;
			card.querySelector<HTMLElement>('.comment-body-toggle')!.click();
			const settled = await waitForWidgetToSettle(card);

			assert.deepStrictEqual({ settled, shrunk: card.getBoundingClientRect().height < expandedHeight }, { settled: true, shrunk: true });
		});
	});

	suite('getConnectorPoints', () => {
		const code: IRect[] = [{ top: 100, left: 50, width: 200, height: 20 }];

		test('connects the closest point of the code to the anchor', () => {
			assert.deepStrictEqual({
				aboveRight: getConnectorPoints(code, { x: 400, y: 40 }),
				right: getConnectorPoints(code, { x: 400, y: 110 }),
				belowRight: getConnectorPoints(code, { x: 400, y: 300 }),
				below: getConnectorPoints(code, { x: 120, y: 160 }),
				aboveLeft: getConnectorPoints(code, { x: 10, y: 10 }),
			}, {
				aboveRight: { from: { x: 250, y: 100 }, to: { x: 400, y: 40 } },
				right: { from: { x: 250, y: 110 }, to: { x: 400, y: 110 } },
				belowRight: { from: { x: 250, y: 120 }, to: { x: 400, y: 300 } },
				below: { from: { x: 120, y: 120 }, to: { x: 120, y: 160 } },
				aboveLeft: { from: { x: 50, y: 100 }, to: { x: 10, y: 10 } },
			});
		});

		test('connects the closest line of code that spans several lines', () => {
			const lines: IRect[] = [...code, { top: 120, left: 50, width: 80, height: 20 }];
			assert.deepStrictEqual({
				besideShorterLine: getConnectorPoints(lines, { x: 200, y: 135 }),
				belowShorterLine: getConnectorPoints(lines, { x: 100, y: 160 }),
				insideShorterLine: getConnectorPoints(lines, { x: 100, y: 130 }),
			}, {
				besideShorterLine: { from: { x: 200, y: 120 }, to: { x: 200, y: 135 } },
				belowShorterLine: { from: { x: 100, y: 140 }, to: { x: 100, y: 160 } },
				insideShorterLine: undefined,
			});
		});

		test('does not connect an anchor within or on the code', () => {
			assert.deepStrictEqual({
				inside: getConnectorPoints(code, { x: 100, y: 110 }),
				onEdge: getConnectorPoints(code, { x: 250, y: 105 }),
				noCode: getConnectorPoints([], { x: 100, y: 110 }),
			}, {
				inside: undefined,
				onEdge: undefined,
				noCode: undefined,
			});
		});
	});

	suite('getConnectorPath', () => {
		const code: IRect[] = [{ top: 100, left: 50, width: 200, height: 20 }];

		test('routes the connector with right angles that enter the widget in the anchor direction', () => {
			assert.deepStrictEqual({
				besideBelow: getConnectorPath(code, { x: 400, y: 300, direction: 'horizontal' }, 0),
				besideLevel: getConnectorPath(code, { x: 400, y: 110, direction: 'horizontal' }, 4),
				belowRight: getConnectorPath(code, { x: 300, y: 200, direction: 'vertical' }, 0),
				belowInRange: getConnectorPath(code, { x: 120, y: 160, direction: 'vertical' }, 4),
				inside: getConnectorPath(code, { x: 100, y: 110, direction: 'horizontal' }, 4),
			}, {
				besideBelow: 'M 250 120 L 384 120 L 384 300 L 400 300',
				besideLevel: 'M 250 110 L 400 110',
				belowRight: 'M 250 120 L 250 160 L 300 160 L 300 200',
				belowInRange: 'M 120 120 L 120 160',
				inside: undefined,
			});
		});

		test('rounds both bends without moving the endpoints', () => {
			assert.deepStrictEqual({
				right: getConnectorPath(code, { x: 400, y: 300, direction: 'horizontal' }, 4),
				left: getConnectorPath(code, { x: 10, y: 40, direction: 'horizontal' }, 4),
				below: getConnectorPath(code, { x: 300, y: 200, direction: 'vertical' }, 4),
			}, {
				right: 'M 250 120 L 380 120 Q 384 120 384 124 L 384 296 Q 384 300 388 300 L 400 300',
				left: 'M 50 100 L 30 100 Q 26 100 26 96 L 26 44 Q 26 40 22 40 L 10 40',
				below: 'M 250 120 L 250 156 Q 250 160 254 160 L 296 160 Q 300 160 300 164 L 300 200',
			});
		});

		test('limits the radius to fit short segments', () => {
			assert.strictEqual(
				getConnectorPath(code, { x: 254, y: 124, direction: 'horizontal' }, 4),
				'M 250 120 L 251 120 Q 252 120 252 121 L 252 123 Q 252 124 253 124 L 254 124'
			);
		});
	});

	suite('CommentThreadConnector', () => {
		test('uses the focus color for the active connector and code outline, regardless of thread state', () => {
			const container = dom.append(mainWindow.document.body, dom.$('div'));
			store.add(toDisposable(() => container.remove()));
			container.style.setProperty('--vscode-focusBorder', 'rgb(0, 120, 212)');
			const editor = createEditor(store, container, 'const value = 1;', 400);
			const connector = store.add(new CommentThreadConnector(editor, 'test.connector'));
			connector.attach();
			store.add(toDisposable(() => connector.detach()));
			connector.render([{ top: 100, left: 50, width: 200, height: 20 }], { x: 350, y: 300, direction: 'horizontal' }, { left: 0, right: 400 });
			const paths = Array.from(container.querySelectorAll('.comment-thread-floating-connector path'));
			const colors = () => paths.map(path => mainWindow.getComputedStyle(path).stroke);
			const states = ['rgb(85, 85, 85)', 'rgb(100, 180, 100)'].map(color => {
				connector.setColor(color);
				connector.setActive(false);
				const inactive = colors();
				connector.setActive(true);
				const active = colors();
				connector.setActive(false);
				return { inactive, active, blurred: colors() };
			});
			assert.deepStrictEqual(states, ['rgb(85, 85, 85)', 'rgb(100, 180, 100)'].map(color => ({
				inactive: [color, color],
				active: ['rgb(0, 120, 212)', 'rgb(0, 120, 212)'],
				blurred: [color, color],
			})));
		});

		test('renders rounded dashed connectors without endpoint markers', () => {
			const container = dom.append(mainWindow.document.body, dom.$('div'));
			store.add(toDisposable(() => container.remove()));
			container.style.setProperty('--vscode-cornerRadius-small', '4px');
			const editor = createEditor(store, container, 'const value = 1;', 400);
			const connector = store.add(new CommentThreadConnector(editor, 'test.connector'));
			connector.attach();
			store.add(toDisposable(() => connector.detach()));
			connector.render([{ top: 100, left: 50, width: 200, height: 20 }], { x: 350, y: 300, direction: 'horizontal' }, { left: 0, right: 400 });
			const overlay = container.querySelector('.comment-thread-floating-connector')!;
			const line = overlay.querySelector('.connector-line')!;
			assert.deepStrictEqual({
				hiddenFromAccessibility: overlay.getAttribute('aria-hidden'),
				endpointMarkers: overlay.querySelectorAll('circle').length,
				curves: line.getAttribute('d')?.match(/Q/g)?.length,
				dashes: mainWindow.getComputedStyle(line).strokeDasharray,
			}, {
				hiddenFromAccessibility: 'true',
				endpointMarkers: 0,
				curves: 2,
				dashes: '4px, 3px',
			});
		});
	});

	suite('getRowsOutlinePath', () => {
		test('outlines the end of each row', () => {
			const rows: IRect[] = [
				{ top: 0, left: 0, width: 100, height: 20 },
				{ top: 20, left: 0, width: 60, height: 20 },
				{ top: 40, left: 0, width: 60, height: 20 },
			];
			assert.deepStrictEqual({
				noRows: getRowsOutlinePath([], 4),
				sharpCorners: getRowsOutlinePath(rows, 0),
				roundedCorners: getRowsOutlinePath(rows.slice(0, 1), 4),
			}, {
				noRows: '',
				sharpCorners: 'M 100 0 L 100 20 L 60 20 L 60 60 L 0 60 L 0 0 Z',
				roundedCorners: 'M 96 0 Q 100 0 100 4 L 100 16 Q 100 20 96 20 L 4 20 Q 0 20 0 16 L 0 4 Q 0 0 4 0 Z',
			});
		});
	});

	suite('getCenteredTop', () => {
		test('centers on the code without going above the document', () => {
			assert.deepStrictEqual({
				shorterThanCode: getCenteredTop(500, 700, 100),
				tallerThanCode: getCenteredTop(500, 520, 200),
				nearDocumentStart: getCenteredTop(20, 40, 200),
			}, {
				shorterThanCode: 550,
				tallerThanCode: 410,
				nearDocumentStart: 0,
			});
		});
	});

	suite('computeFloatingWidgetPlacement', () => {
		const request: IFloatingWidgetPlacementRequest = {
			minLeft: 60,
			maxRight: 1000,
			width: 400,
			height: 200,
			code: { top: 500, left: 60, width: 300, height: 40 },
			obstacles: [],
			scrollableHeight: 5000
		};

		test('centers the widget vertically on the code at the right edge of the editor', () => {
			assert.deepStrictEqual(computeFloatingWidgetPlacement(request), { top: 420, left: 592, centered: true });
		});

		test('places the widget below the code, at the right edge of the editor, when there is no room next to it', () => {
			assert.deepStrictEqual({
				longCode: computeFloatingWidgetPlacement({ ...request, code: { top: 500, left: 60, width: 560, height: 40 } }),
				indentedCode: computeFloatingWidgetPlacement({ ...request, code: { top: 500, left: 700, width: 280, height: 20 } }),
				narrowEditor: computeFloatingWidgetPlacement({ ...request, maxRight: 500 }),
			}, {
				longCode: { top: 548, left: 592, centered: false },
				indentedCode: { top: 528, left: 592, centered: false },
				narrowEditor: { top: 548, left: 92, centered: false },
			});
		});

		test('places the widget at the top of the document for file comments', () => {
			assert.deepStrictEqual(computeFloatingWidgetPlacement({ ...request, code: undefined }), { top: 0, left: 592, centered: true });
		});

		test('moves the widget below the widgets it would cover', () => {
			assert.deepStrictEqual(computeFloatingWidgetPlacement({
				...request,
				obstacles: [
					{ top: 300, left: 600, width: 300, height: 150, codeTop: 360 },
					{ top: 460, left: 500, width: 300, height: 100, codeTop: 480 },
					{ top: 0, left: 600, width: 300, height: 100, codeTop: 20 },
				]
			}), { top: 568, left: 592, centered: false });
		});

		test('places a new comment right after the end of the code when there is room', () => {
			assert.deepStrictEqual({
				room: computeFloatingWidgetPlacement({ ...request, besideCode: true }),
				noRoom: computeFloatingWidgetPlacement({ ...request, besideCode: true, code: { top: 500, left: 60, width: 560, height: 40 } }),
				besideOtherWidget: computeFloatingWidgetPlacement({ ...request, besideCode: true, obstacles: [{ top: 480, left: 400, width: 300, height: 100, codeTop: 440 }] }),
			}, {
				room: { top: 500, left: 384, centered: false },
				noRoom: { top: 548, left: 592, centered: false },
				besideOtherWidget: { top: 588, left: 384, centered: false },
			});
		});

		test('places an existing comment right after the end of the lines next to the code when there is room', () => {
			assert.deepStrictEqual({
				afterLines: computeFloatingWidgetPlacement({ ...request, linesRight: 400 }),
				linesShorterThanCode: computeFloatingWidgetPlacement({ ...request, linesRight: 200 }),
				noRoomAfterLines: computeFloatingWidgetPlacement({ ...request, linesRight: 700 }),
			}, {
				afterLines: { top: 420, left: 424, centered: true },
				linesShorterThanCode: { top: 420, left: 384, centered: true },
				noRoomAfterLines: { top: 420, left: 592, centered: true },
			});
		});

		test('moves the widget to the closest free position above or below the widgets it would cover', () => {
			assert.deepStrictEqual({
				closerAbove: computeFloatingWidgetPlacement({ ...request, obstacles: [{ top: 380, left: 600, width: 300, height: 300, codeTop: 600 }] }),
				// The document ends at 1000 and can't be scrolled further, so there is no room below the other widget.
				belowOutOfReach: computeFloatingWidgetPlacement({
					...request,
					height: 360,
					code: { top: 940, left: 60, width: 300, height: 20 },
					obstacles: [{ top: 632, left: 592, width: 400, height: 360, codeTop: 960 }],
					scrollableHeight: 1000
				}),
				noFreePosition: computeFloatingWidgetPlacement({ ...request, obstacles: [{ top: 0, left: 600, width: 300, height: 400, codeTop: 520 }], scrollableHeight: 400 }),
			}, {
				closerAbove: { top: 172, left: 592, centered: false },
				belowOutOfReach: { top: 264, left: 592, centered: false },
				noFreePosition: { top: 192, left: 592, centered: false },
			});
		});

		test('keeps the widgets in the order of their code', () => {
			assert.deepStrictEqual({
				aboveWidgetForLaterCode: computeFloatingWidgetPlacement({ ...request, obstacles: [{ top: 340, left: 600, width: 300, height: 200, codeTop: 600 }] }),
				belowWidgetForEarlierCode: computeFloatingWidgetPlacement({ ...request, obstacles: [{ top: 480, left: 600, width: 300, height: 300, codeTop: 400 }] }),
				noRoomOnItsSide: computeFloatingWidgetPlacement({ ...request, obstacles: [{ top: 100, left: 600, width: 300, height: 400, codeTop: 600 }] }),
				// A widget that was moved above the code of this one doesn't keep this one from staying above the others.
				besideMovedWidget: computeFloatingWidgetPlacement({
					...request,
					obstacles: [{ top: 380, left: 600, width: 300, height: 100, codeTop: 560 }, { top: 0, left: 600, width: 300, height: 100, codeTop: 600 }]
				}),
			}, {
				aboveWidgetForLaterCode: { top: 132, left: 592, centered: false },
				belowWidgetForEarlierCode: { top: 788, left: 592, centered: false },
				noRoomOnItsSide: { top: 508, left: 592, centered: false },
				besideMovedWidget: { top: 172, left: 592, centered: false },
			});
		});
	});

	suite('isInTheWayOf', () => {
		test('is in the way of a widget that it covers, or that it is out of the order of their code with', () => {
			const earlier = { top: 400, left: 600, width: 300, height: 200, codeTop: 300 };
			assert.deepStrictEqual({
				covering: isInTheWayOf({ top: 500, left: 650, width: 300, height: 200, codeTop: 600 }, earlier),
				aboveForLaterCode: isInTheWayOf({ top: 100, left: 650, width: 300, height: 200, codeTop: 600 }, earlier),
				belowForLaterCode: isInTheWayOf({ top: 700, left: 650, width: 300, height: 200, codeTop: 600 }, earlier),
				besideForLaterCode: isInTheWayOf({ top: 100, left: 100, width: 300, height: 200, codeTop: 600 }, earlier),
				aboveForSameCode: isInTheWayOf({ top: 100, left: 650, width: 300, height: 200, codeTop: 300 }, earlier),
			}, {
				covering: true,
				aboveForLaterCode: true,
				belowForLaterCode: false,
				besideForLaterCode: false,
				aboveForSameCode: false,
			});
		});
	});

	suite('getDefaultFloatingWidgetWidth', () => {
		test('starts a new comment wider than other widgets when the editor has room for it', () => {
			assert.deepStrictEqual({
				existingComment: getDefaultFloatingWidgetWidth(1000, 1000, false),
				newComment: getDefaultFloatingWidgetWidth(1000, 1000, true),
				newCommentInWideEditor: getDefaultFloatingWidgetWidth(2000, 2000, true),
				newCommentInNarrowEditor: getDefaultFloatingWidgetWidth(500, 500, true),
			}, {
				existingComment: 400,
				newComment: 500,
				newCommentInWideEditor: 640,
				newCommentInNarrowEditor: 320,
			});
		});

		test('starts out as wide as the user last chose, as far as the editor has room for it', () => {
			assert.deepStrictEqual({
				existingComment: getDefaultFloatingWidgetWidth(1000, 1000, false, 700),
				newComment: getDefaultFloatingWidgetWidth(1000, 1000, true, 280),
				widerThanEditor: getDefaultFloatingWidgetWidth(1000, 600, true, 700),
			}, {
				existingComment: 700,
				newComment: 280,
				widerThanEditor: 600,
			});
		});
	});

	suite('shouldDockFloatingWidgets', () => {
		test('docks the widgets when the editor is too narrow for them to leave enough columns of code beside them', () => {
			// 20 columns of 8px characters, the gap after the code, the narrowest default width and the margin take 512px.
			assert.deepStrictEqual({
				tooNarrow: shouldDockFloatingWidgets(511, 8),
				wideEnough: shouldDockFloatingWidgets(512, 8),
				wideEnoughForSmallerFont: shouldDockFloatingWidgets(500, 7),
				tooNarrowForLargerFont: shouldDockFloatingWidgets(540, 10),
			}, {
				tooNarrow: true,
				wideEnough: false,
				wideEnoughForSmallerFont: false,
				tooNarrowForLargerFont: true,
			});
		});
	});

	suite('getViewZoneOffset', () => {
		test('stacks a view zone below the zones before it after the same line', () => {
			const zones = [
				{ id: 'a', afterLineNumber: 3, height: 50 },
				{ id: 'b', afterLineNumber: 5, height: 20 },
				{ id: 'c', afterLineNumber: 5, height: 30 },
				{ id: 'd', afterLineNumber: 5, height: 40 },
				{ id: 'e', afterLineNumber: 8, height: 60 },
			];
			assert.deepStrictEqual({
				firstAfterLine: getViewZoneOffset(zones, 'b'),
				lastAfterLine: getViewZoneOffset(zones, 'd'),
				aloneAfterLine: getViewZoneOffset(zones, 'e'),
				missing: getViewZoneOffset(zones, 'f'),
			}, {
				firstAfterLine: { afterLineNumber: 5, offset: 0 },
				lastAfterLine: { afterLineNumber: 5, offset: 50 },
				aloneAfterLine: { afterLineNumber: 8, offset: 0 },
				missing: undefined,
			});
		});
	});

	suite('FloatingWidgetDockZone', () => {
		test('makes the space below the code as soon as it is requested, before the other space after the code', () => {
			const disposables = store.add(new DisposableStore());
			const container = dom.append(mainWindow.document.body, dom.$('div'));
			disposables.add(toDisposable(() => container.remove()));
			const editor = createEditor(disposables, container, 'one\ntwo\nthree\nfour', 300);
			editor.changeViewZones(accessor => accessor.addZone({ afterLineNumber: 2, heightInPx: 30, domNode: dom.$('div') }));
			const zone = disposables.add(new FloatingWidgetDockZone(editor));

			// The code below the space moves out of the way of the widget that is placed in it at once.
			const states: { spaceTop: number | undefined; nextLineTop: number }[] = [];
			const captureState = () => states.push({ spaceTop: zone.getTop(), nextLineTop: editor.getTopForLineNumber(3) });
			zone.show(2, 50);
			captureState();
			zone.show(2, 80);
			captureState();
			zone.hide();
			captureState();

			assert.deepStrictEqual(states, [
				{ spaceTop: 40, nextLineTop: 120 },
				{ spaceTop: 40, nextLineTop: 150 },
				{ spaceTop: undefined, nextLineTop: 70 },
			]);
		});

		test('finds the space below the spaces of the other widgets that are docked below the same code', () => {
			const disposables = store.add(new DisposableStore());
			const container = dom.append(mainWindow.document.body, dom.$('div'));
			disposables.add(toDisposable(() => container.remove()));
			const editor = createEditor(disposables, container, 'one\ntwo\nthree\nfour', 300);
			const first = disposables.add(new FloatingWidgetDockZone(editor));
			const second = disposables.add(new FloatingWidgetDockZone(editor));

			first.show(2, 50);
			second.show(2, 60);
			const stacked = { first: first.getTop(), second: second.getTop() };
			first.hide();
			const alone = { first: first.getTop(), second: second.getTop() };

			assert.deepStrictEqual({ stacked, alone }, {
				stacked: { first: 40, second: 90 },
				alone: { first: undefined, second: 40 },
			});
		});

		test('changes the space a whole line at a time while asked to', () => {
			const disposables = store.add(new DisposableStore());
			const container = dom.append(mainWindow.document.body, dom.$('div'));
			disposables.add(toDisposable(() => container.remove()));
			const editor = createEditor(disposables, container, 'one\ntwo\nthree\nfour', 300);
			const zone = disposables.add(new FloatingWidgetDockZone(editor));
			let zoneChanges = 0;
			disposables.add(editor.onDidChangeViewZones(() => zoneChanges++));

			// Lines are 20px tall.
			const nextLineTops: number[] = [];
			for (const [height, wholeLines] of [[50, true], [55, true], [61, true], [55, false]] as const) {
				zone.show(2, height, wholeLines);
				nextLineTops.push(editor.getTopForLineNumber(3));
			}

			assert.deepStrictEqual({ nextLineTops, zoneChanges }, { nextLineTops: [100, 100, 120, 95], zoneChanges: 3 });
		});
	});

	suite('FloatingWidgetRoom', () => {
		test('scrolls the multi diff view that the editor is shown in down, but not up', () => {
			const disposables = store.add(new DisposableStore());
			const view = dom.append(mainWindow.document.body, dom.$('.multiDiffEditor'));
			disposables.add(toDisposable(() => view.remove()));
			let content: HTMLElement | undefined;
			const scrollView = disposables.add(new CompressedVirtualizedScrollView(view, constObservable(new dom.Dimension(400, 200)), constObservable(0), context => {
				content = context.contentDomNode;
				return constObservable([{ size: constObservable(1000), maxScroll: constObservable({ maxScroll: 0 }), render: () => { }, hide: () => { } }]);
			}));
			view.appendChild(scrollView.domNode);
			const editorContainer = dom.append(content!, dom.$('div'));
			editorContainer.style.position = 'absolute';
			editorContainer.style.top = '50px';
			const room = disposables.add(new FloatingWidgetRoom(createEditor(disposables, editorContainer, 'one\ntwo', 900), () => []));

			const initialTop = room.getViewport().top;
			room.scrollDownTo(initialTop - 30);
			const topAfterScrollingUp = room.getViewport().top;
			room.scrollDownTo(initialTop + 120);
			const topAfterScrollingDown = room.getViewport().top;
			// The browser lets the view know that its content scrolled natively.
			content!.parentElement!.dispatchEvent(new Event('scroll'));

			assert.deepStrictEqual({
				initialTop,
				topAfterScrollingUp,
				topAfterScrollingDown,
				viewScrollTop: scrollView.getScrollPosition().scrollTop,
			}, {
				initialTop: -50,
				topAfterScrollingUp: -50,
				topAfterScrollingDown: 70,
				viewScrollTop: 120,
			});
		});
	});

	suite('getWidthBesideCode', () => {
		test('is as wide as preferred, or as wide as there is room for after the end of the code', () => {
			const code = { top: 500, left: 60, width: 300, height: 20 };
			assert.deepStrictEqual({
				room: getWidthBesideCode(code, 200, 400, 240, 1000, []),
				lessRoom: getWidthBesideCode({ ...code, width: 500 }, 200, 560, 240, 1000, []),
				narrowEditor: getWidthBesideCode({ ...code, width: 100 }, 200, 280, 240, 500, []),
				tooLittleRoom: getWidthBesideCode({ ...code, width: 700 }, 200, 400, 240, 1000, []),
				narrowerThanContent: getWidthBesideCode({ ...code, width: 500 }, 200, 560, 450, 1000, []),
			}, {
				room: 400,
				lessRoom: 408,
				narrowEditor: 280,
				tooLittleRoom: undefined,
				narrowerThanContent: undefined,
			});
		});

		test('leaves room for the widgets beside the code', () => {
			const code = { top: 500, left: 60, width: 300, height: 20 };
			assert.deepStrictEqual({
				besideWidget: getWidthBesideCode(code, 200, 400, 240, 1000, [{ top: 400, left: 750, width: 240, height: 150 }]),
				tooCloseToWidget: getWidthBesideCode(code, 200, 400, 240, 1000, [{ top: 650, left: 650, width: 340, height: 100 }]),
				aboveAndBelowWidgets: getWidthBesideCode(code, 200, 400, 240, 1000, [{ top: 300, left: 400, width: 300, height: 200 }, { top: 700, left: 400, width: 300, height: 100 }]),
				widgetOverCode: getWidthBesideCode(code, 200, 400, 240, 1000, [{ top: 500, left: 300, width: 200, height: 100 }]),
			}, {
				besideWidget: 358,
				tooCloseToWidget: undefined,
				aboveAndBelowWidgets: 400,
				widgetOverCode: undefined,
			});
		});
	});

	suite('getPlacementBesideLines', () => {
		test('goes after the lines that leave it room, and is as wide as its content fills, up to a readable width', () => {
			assert.deepStrictEqual({
				shortLines: placeBesideLines([100, 300, 200]),
				contentWiderThanRoom: placeBesideLines([100, 400, 200], { naturalWidth: 900 }),
				readableWidth: placeBesideLines([100, 300], { maxRight: 1400, naturalWidth: 900 }),
				codeEndsAfterLines: placeBesideLines([100, 300], { codeRight: 400 }),
				longLineWithRoomAfterIt: placeBesideLines([100, 600, 200]),
				lineNotNextToWidget: placeBesideLines([100, 300, 200, 700], { bottom: 60 }),
			}, {
				shortLines: { linesRight: 300, width: 450 },
				contentWiderThanRoom: { linesRight: 400, width: 568 },
				readableWidth: { linesRight: 300, width: 640 },
				codeEndsAfterLines: { linesRight: 400, width: 450 },
				longLineWithRoomAfterIt: { linesRight: 600, width: 368 },
				lineNotNextToWidget: { linesRight: 300, width: 450 },
			});
		});

		test('hides a couple of lines that leave it no room after them, at its default width', () => {
			assert.deepStrictEqual({
				lineEndingInTheMiddle: placeBesideLines([100, 700, 200]),
				twoLongLines: placeBesideLines([100, 700, 300, 1400]),
				threeLongLines: placeBesideLines([700, 1400, 300, 800]),
				codeLeavesNoRoom: placeBesideLines([100, 300], { codeRight: 700 }),
			}, {
				lineEndingInTheMiddle: { linesRight: 200, width: 300 },
				twoLongLines: { linesRight: 300, width: 300 },
				threeLongLines: undefined,
				codeLeavesNoRoom: undefined,
			});
		});

		function placeBesideLines(rights: number[], { bottom = rights.length * 20, codeRight = 60, maxRight = 1000, naturalWidth = 450 } = {}) {
			const lines = rights.map((right, i) => ({ top: i * 20, left: 60, width: right - 60, height: 20 }));
			return getPlacementBesideLines(lines, 0, bottom, codeRight, maxRight, 300, naturalWidth);
		}
	});

	suite('getRevealScrollTop', () => {
		const viewportHeight = 600;

		test('scrolls only when the code or the widget is out of view', () => {
			const code = { top: 1000, bottom: 1020 };
			const widget = { top: 830, bottom: 1190 };
			assert.deepStrictEqual({
				inView: getRevealScrollTop(code, widget, 700, viewportHeight),
				belowView: getRevealScrollTop(code, widget, 0, viewportHeight),
			}, {
				inView: undefined,
				belowView: 710,
			});
		});

		test('shows the whole widget when it does not fit in the viewport together with the code', () => {
			// The widget is centered on code that is taller than the viewport.
			const tallCode = { top: 1000, bottom: 3000 };
			const centeredWidget = { top: 1820, bottom: 2180 };
			assert.deepStrictEqual({
				centeredOnTallCode: getRevealScrollTop(tallCode, centeredWidget, 0, viewportHeight),
				widgetAlreadyInView: getRevealScrollTop(tallCode, centeredWidget, 1700, viewportHeight),
				farBelowCode: getRevealScrollTop({ top: 1000, bottom: 1020 }, { top: 2000, bottom: 2360 }, 0, viewportHeight),
				tallerThanViewport: getRevealScrollTop(tallCode, { top: 1500, bottom: 2200 }, 0, viewportHeight),
			}, {
				centeredOnTallCode: 1588,
				widgetAlreadyInView: undefined,
				farBelowCode: 1768,
				tallerThanViewport: 1492,
			});
		});
	});

	suite('FloatingWidgetSizeModel', () => {
		const code = { top: 1000, bottom: 1020 };
		const collapsedReply = { fixed: 100, comments: 2000 };
		const expandedReply = { fixed: 180, comments: 2000 };
		const scrollableHeight = 5000;

		function createModel(): FloatingWidgetSizeModel {
			const model = new FloatingWidgetSizeModel();
			model.captureEditorSize({ width: 1000, height: 600 });
			return model;
		}

		test('can be as wide as the editor, and is shown as wide as its content fills but not too narrow, unless something is being written', () => {
			const model = createModel();
			assert.deepStrictEqual({
				narrowContent: model.getWidthRange({ minimum: 100, natural: 180 }),
				wideContent: model.getWidthRange({ minimum: 300, natural: 700 }),
				defaultForNarrowContent: model.getDefaultWidth({ minimum: 100, natural: 180 }, 400, false),
				defaultForNarrowContentInNarrowEditor: model.getDefaultWidth({ minimum: 100, natural: 180 }, 280, false),
				defaultForWideContent: model.getDefaultWidth({ minimum: 300, natural: 700 }, 400, false),
				defaultWhileEditing: model.getDefaultWidth({ minimum: 100, natural: 180 }, 400, true),
				defaultWiderThanEditor: model.getDefaultWidth({ minimum: 300, natural: 1400 }, 1200, false),
			}, {
				narrowContent: { min: 240, max: 1000 },
				wideContent: { min: 300, max: 1000 },
				defaultForNarrowContent: 320,
				defaultForNarrowContentInNarrowEditor: 280,
				defaultForWideContent: 400,
				defaultWhileEditing: 400,
				defaultWiderThanEditor: 1000,
			});
		});

		test('shows the title, reply and some comments, and is no taller than its content or the editor', () => {
			const model = createModel();
			assert.deepStrictEqual({
				fewComments: model.getHeightRange({ fixed: 100, comments: 30 }),
				manyComments: model.getHeightRange({ fixed: 100, comments: 300 }),
				tallerThanEditor: model.getHeightRange(collapsedReply),
			}, {
				fewComments: { min: 130, max: 130 },
				manyComments: { min: 140, max: 400 },
				tallerThanEditor: { min: 140, max: 584 },
			});
		});

		test('sizes itself to its content, up to part of the editor, unless the user chose a height', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			assert.deepStrictEqual({
				auto: model.getHeight(collapsedReply, undefined),
				autoFewComments: model.getHeight({ fixed: 100, comments: 100 }, undefined),
				chosen: model.getHeight(collapsedReply, 500),
				chosenTallerThanEditor: model.getHeight(collapsedReply, 900),
			}, {
				auto: 360,
				autoFewComments: 200,
				chosen: 500,
				chosenTallerThanEditor: 584,
			});
		});

		test('is placed no taller than the height the user chose, as far as the editor has room for it', () => {
			const model = createModel();
			assert.deepStrictEqual({
				auto: model.getMaxHeight(undefined),
				chosenTallerThanAuto: model.getMaxHeight(500),
				chosenTallerThanEditor: model.getMaxHeight(900),
				chosenShorterThanMinimum: model.getMaxHeight(30),
			}, {
				auto: 360,
				chosenTallerThanAuto: 500,
				chosenTallerThanEditor: 584,
				chosenShorterThanMinimum: 64,
			});
		});

		test('keeps some of the comments when the widget is too short for the rest of its content', () => {
			const model = createModel();
			assert.deepStrictEqual({
				fits: model.getCommentsHeight(collapsedReply, 360),
				tooShortForReply: model.getCommentsHeight({ fixed: 180, comments: 2000 }, 134),
				tooShortWithFewComments: model.getCommentsHeight({ fixed: 180, comments: 20 }, 134),
			}, {
				fits: 260,
				tooShortForReply: 40,
				tooShortWithFewComments: 20,
			});
		});

		test('grows down by as much as its reply grows', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			const collapsedHeight = model.getHeight(collapsedReply, undefined);
			const collapsed = { height: collapsedHeight, top: model.getTop(undefined, code, collapsedHeight, scrollableHeight) };
			const growthChanged = model.updateGrowth(expandedReply);
			const expandedHeight = model.getHeight(expandedReply, undefined);
			const expanded = { growthChanged, height: expandedHeight, top: model.getTop(undefined, code, expandedHeight, scrollableHeight), chosenHeight: model.getHeight(expandedReply, 300) };
			// A height chosen while the reply is expanded includes the reply.
			model.resetGrowth();
			model.updateGrowth(expandedReply);
			assert.deepStrictEqual({ collapsed, expanded, chosenWhileExpanded: model.getHeight(expandedReply, 300) }, {
				collapsed: { height: 360, top: 830 },
				expanded: { growthChanged: true, height: 440, top: 830, chosenHeight: 380 },
				chosenWhileExpanded: 300,
			});
		});

		test('moves up to keep its grown reply within the editor until the reply is no longer grown', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			model.updateGrowth(expandedReply);
			const shifts: number[] = [];
			// The widget's top is 400px below the top of the editor, so the expanded reply extends past its bottom.
			model.updateUpwardShift(0, code, 440, 600, 600);
			shifts.push(model.upwardShift);
			const shiftedTop = model.getTop(0, code, 440, scrollableHeight);
			// The widget doesn't move back down while its reply is grown, such as when the editor scrolls.
			model.updateUpwardShift(0, code, 440, 900, 600);
			shifts.push(model.upwardShift);
			model.updateGrowth(collapsedReply);
			model.updateUpwardShift(0, code, 360, 600, 600);
			shifts.push(model.upwardShift);
			assert.deepStrictEqual({ shifts, shiftedTop }, { shifts: [248, 248, 0], shiftedTop: 752 });
		});

		test('does not move up past the top of the editor', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			model.updateGrowth(expandedReply);
			// The editor became shorter than the widget after the widget was shown. Its top is 100px below the editor's top.
			model.updateUpwardShift(0, code, 440, 900, 400);
			assert.strictEqual(model.upwardShift, 92);
		});

		test('lets the reply grow until the widget is as tall as the editor, or one that became shorter while the reply is grown', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			model.updateGrowth(expandedReply);
			const captured = { room: model.getRoomBelowComments(expandedReply), height: model.getHeight(expandedReply, undefined) };
			// Like the part of the multi diff editor that is in view, the editor can be a fraction of a pixel tall.
			model.fitEditorHeight(400.6);
			const shorter = { room: model.getRoomBelowComments(expandedReply), height: model.getHeight(expandedReply, undefined) };
			// The widget doesn't grow past the size it captured when the editor became taller instead.
			model.fitEditorHeight(900);
			const taller = model.getRoomBelowComments(expandedReply);
			model.fitEditorHeight(400);
			model.updateGrowth(collapsedReply);
			const collapsed = model.getRoomBelowComments(expandedReply);
			model.updateGrowth(expandedReply);
			model.fitEditorHeight(400);
			model.resetGrowth();
			assert.deepStrictEqual({ captured, shorter, taller, collapsed, reset: model.getRoomBelowComments(expandedReply) }, {
				captured: { room: 364, height: 440 },
				shorter: { room: 164, height: 384 },
				taller: 364,
				collapsed: 364,
				reset: 364,
			});
		});

		test('stays within the area that the editor can scroll through', () => {
			const model = createModel();
			model.updateGrowth(collapsedReply);
			// The commented code is the last line of a document that can't be scrolled beyond its last line.
			assert.deepStrictEqual({
				belowLastLine: model.getTop(28, code, 360, 1020),
				centeredOnLastLine: model.getTop(undefined, code, 360, 1020),
				documentShorterThanWidget: model.getTop(28, code, 360, 300),
			}, {
				belowLastLine: 652,
				centeredOnLastLine: 652,
				documentShorterThanWidget: 0,
			});
		});

		test('is limited by the editor size it captured, rather than the current one', () => {
			const model = createModel();
			const maxSize = () => ({ width: model.getWidthRange({ minimum: 300, natural: 1400 }).max, height: model.getHeightRange(collapsedReply).max });
			const captured = maxSize();
			model.growEditorSize({ width: 800, height: 900 });
			const grown = maxSize();
			model.captureEditorSize({ width: 800, height: 400 });
			assert.deepStrictEqual({ captured, grown, recaptured: maxSize() }, {
				captured: { width: 1000, height: 584 },
				grown: { width: 1000, height: 884 },
				recaptured: { width: 800, height: 384 },
			});
		});
	});
});
