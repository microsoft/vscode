/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { extUri } from '../../../../../base/common/resources.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IEditorMouseEvent, MouseTargetType } from '../../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { CommentThread } from '../../../../../editor/common/languages.js';
import { ITestCodeEditor, withAsyncTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IMenuService, MenuId, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CommentController, isContextMenuMouseEvent } from '../../browser/commentsController.js';
import { CommentGlyphWidget } from '../../browser/commentGlyphWidget.js';
import { ICommentInfo, ICommentService, CommentUserAction } from '../../browser/commentService.js';
import { ReviewZoneWidget } from '../../browser/commentThreadZoneWidget.js';
import { ReviewFloatingWidget } from '../../browser/commentThreadFloatingWidget.js';
import { ICommentThreadChangedEvent } from '../../common/commentModel.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING, COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING } from '../../common/commentsConfiguration.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';

suite('CommentController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function createThread(line: number): CommentThread<IRange> {
		return new class extends mock<CommentThread<IRange>>() {
			override readonly threadId = `thread-${line}`;
			override readonly range = new Range(line, 1, line, 1);
			override readonly comments = [];
			override readonly isDisposed = false;
			override resource: string | null = null;
		}();
	}

	/**
	 * Shows the threads of a comment controller in an editor, in fake widgets that record when they are displayed,
	 * updated and disposed, and runs the test with a way to compute the comments again.
	 * @param display Lets the test decide when displaying a thread's widget finishes.
	 */
	async function withCommentWidgets(getThreads: () => readonly CommentThread<IRange>[], display: () => Promise<void>, run: (recompute: () => Promise<void>, events: readonly string[], add: (thread: CommentThread<IRange>) => void, change: (thread: CommentThread<IRange>) => void, editor: ITestCodeEditor, controller: CommentController, mouse: { down: (e: IEditorMouseEvent) => void; up: (e: IEditorMouseEvent) => void }, remove: (thread: CommentThread<IRange>) => void) => Promise<void>, options?: { onDidChangeExpandedState?: Emitter<boolean>; onDidClose?: Emitter<ReviewZoneWidget | undefined>; isAgentsWindow?: boolean; telemetryService?: ITelemetryService; menuService?: IMenuService; contextMenuService?: IContextMenuService; assignedSettings?: Record<string, unknown>; userSettings?: Record<string, unknown> }): Promise<void> {
		const events: string[] = [];
		const onDidUpdateCommentingRanges = store.add(new Emitter<{ uniqueOwner: string }>());
		const onDidUpdateCommentThreads = store.add(new Emitter<ICommentThreadChangedEvent>());
		const commentService = new class extends mock<ICommentService>() {
			override readonly isCommentingEnabled = true;
			override readonly onDidDeleteDataProvider = Event.None;
			override readonly onDidSetDataProvider = Event.None;
			override readonly onDidUpdateCommentingRanges = onDidUpdateCommentingRanges.event;
			override readonly onDidSetResourceCommentInfos = Event.None;
			override readonly onDidChangeCommentingEnabled = Event.None;
			override readonly onDidUpdateCommentThreads = onDidUpdateCommentThreads.event;
			override readonly onDidChangeCurrentCommentThread = Event.None;
			override getDocumentComments(resource: URI): Promise<ICommentInfo[]> {
				return Promise.resolve([{ uniqueOwner: 'test', threads: [...getThreads()], commentingRanges: { resource, ranges: [new Range(1, 1, 3, 1)], fileComments: false } }]);
			}
			override removeContinueOnComment(): undefined {
				return undefined;
			}
			override createCommentThreadTemplate(_uniqueOwner: string, _resource: URI, range: IRange | undefined): Promise<void> {
				events.push(`template:${range && Range.lift(range)}`);
				return Promise.resolve();
			}
			override logCommentAction(uniqueOwner: string, action: CommentUserAction, commentCount: number): void {
				events.push(`action:${uniqueOwner}:${action}:${commentCount}`);
			}
			override resourceHasCommentingRanges(): boolean {
				return false;
			}
			override registerContinueOnCommentProvider(): IDisposable {
				return Disposable.None;
			}
		}();
		const contextKeyService = new MockContextKeyService();
		IsSessionsWindowContext.bindTo(contextKeyService).set(!!options?.isAgentsWindow);
		const services = new ServiceCollection(
			[ICommentService, commentService],
			[IConfigurationService, new TestExperimentConfigurationService({ 'diffEditor.renderSideBySide': true, [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true, ...options?.assignedSettings }, options?.userSettings)],
			[IContextKeyService, contextKeyService],
			[IContextMenuService, options?.contextMenuService ?? new class extends mock<IContextMenuService>() { }()],
			[IMenuService, options?.menuService ?? new class extends mock<IMenuService>() { }()],
			[IQuickInputService, new class extends mock<IQuickInputService>() { }()],
			[IViewsService, new class extends mock<IViewsService>() { }()],
			[IEditorService, new class extends mock<IEditorService>() { }()],
			[IUriIdentityService, new class extends mock<IUriIdentityService>() { override readonly extUri = extUri; }()],
		);
		if (options?.telemetryService) {
			services.set(ITelemetryService, options.telemetryService);
		}

		await withAsyncTestCodeEditor(['line 1', 'line 2', 'line 3'], { serviceCollection: services }, async (editor, _viewModel, instantiationService) => {
			const createWidget = (uniqueOwner: string, thread: CommentThread<IRange>) => new class extends mock<ReviewZoneWidget>() {
				override get uniqueOwner() {
					return uniqueOwner;
				}
				override get commentThread() {
					return thread;
				}
				override get onDidChangeExpandedState() {
					return options?.onDidChangeExpandedState?.event ?? Event.None;
				}
				override get onDidClose() {
					return options?.onDidClose?.event ?? Event.None;
				}
				override async display(): Promise<void> {
					events.push(`display:${thread.threadId}`);
					await display();
				}
				override async update(): Promise<void> {
					events.push(`update:${thread.threadId}`);
				}
				override getPendingComments() {
					return { newComment: undefined, edits: {} };
				}
				override dispose(): void {
					events.push(`dispose:${thread.threadId}`);
					options?.onDidClose?.fire(undefined);
				}
			}();
			const createInstance = sinon.stub(instantiationService, 'createInstance').callThrough();
			for (const widgetCtor of [ReviewZoneWidget, ReviewFloatingWidget]) {
				createInstance.withArgs(widgetCtor).callsFake((_ctor, _editor, uniqueOwner, thread) => createWidget(uniqueOwner as string, thread as CommentThread<IRange>));
			}

			// A test editor has no view to send mouse events, so the test sends them.
			const mouseDown = store.add(new Emitter<IEditorMouseEvent>());
			const mouseUp = store.add(new Emitter<IEditorMouseEvent>());
			sinon.replace(editor, 'onMouseDown', mouseDown.event);
			sinon.replace(editor, 'onMouseUp', mouseUp.event);

			const controller = instantiationService.createInstance(CommentController, editor);
			try {
				await timeout(0);
				await run(async () => {
					onDidUpdateCommentingRanges.fire({ uniqueOwner: 'test' });
					await timeout(0);
				}, events, thread => {
					thread.resource = editor.getModel().uri.toString();
					onDidUpdateCommentThreads.fire({ uniqueOwner: 'test', owner: 'test', ownerLabel: 'Test', added: [thread], removed: [], changed: [], pending: [] });
				}, thread => {
					thread.resource = editor.getModel().uri.toString();
					onDidUpdateCommentThreads.fire({ uniqueOwner: 'test', owner: 'test', ownerLabel: 'Test', added: [], removed: [], changed: [thread], pending: [] });
				}, editor, controller, { down: e => mouseDown.fire(e), up: e => mouseUp.fire(e) }, thread => {
					onDidUpdateCommentThreads.fire({ uniqueOwner: 'test', owner: 'test', ownerLabel: 'Test', added: [], removed: [thread], changed: [], pending: [] });
				});
			} finally {
				controller.dispose();
			}
		});
	}

	test('opens the comment glyph menu on a right click, and on a Ctrl-click on macOS', () => {
		const clicks = {
			left: { leftButton: true, rightButton: false, ctrlKey: false },
			right: { leftButton: false, rightButton: true, ctrlKey: false },
			ctrlLeft: { leftButton: true, rightButton: false, ctrlKey: true },
		};
		const opens = (macintosh: boolean) => Object.fromEntries(Object.entries(clicks).map(([name, click]) => [name, isContextMenuMouseEvent(click, macintosh)]));

		assert.deepStrictEqual({ macOS: opens(true), other: opens(false) }, {
			macOS: { left: false, right: true, ctrlLeft: true },
			other: { left: false, right: true, ctrlLeft: false },
		});
	});

	test('a right click on a comment glyph opens its menu instead of adding a comment, and a left click adds one', async () => {
		const menus: string[] = [];
		const menuService = new class extends mock<IMenuService>() {
			override getMenuActions(id: MenuId) {
				menus.push(`menu:${id.id}`);
				return [['inline', ['workbench.action.collapseAllComments', 'workbench.action.expandAllComments'].map(commandId => upcastPartial<MenuItemAction>({ id: commandId }))]] satisfies [string, MenuItemAction[]][];
			}
		}();
		const contextMenuService = new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void {
				menus.push(`shown:${(delegate.getActions?.() ?? []).map(action => action.id).join(',')}`);
			}
		}();
		const click = (line: number, button: { leftButton: boolean; rightButton: boolean }) => {
			const glyph = document.createElement('div');
			glyph.className = 'comment-range-glyph comment-diff-added';
			return upcastPartial<IEditorMouseEvent>({
				event: upcastPartial<IEditorMouseEvent['event']>({ ...button, ctrlKey: false, posx: 0, posy: 0, preventDefault: () => { }, stopPropagation: () => { } }),
				target: {
					type: MouseTargetType.GUTTER_LINE_DECORATIONS,
					element: glyph,
					position: new Position(line, 1),
					range: new Range(line, 1, line, 1),
					mouseColumn: 1,
					detail: { isAfterLines: false, glyphMarginLeft: 0, glyphMarginWidth: 0, lineNumbersWidth: 0, offsetX: 0 },
				},
			});
		};

		await withCommentWidgets(() => [], () => Promise.resolve(), async (_recompute, events, _add, _change, _editor, _controller, mouse) => {
			const right = click(2, { leftButton: false, rightButton: true });
			mouse.down(right);
			mouse.up(right);
			const afterRightClick = { menus: [...menus], events: [...events] };

			const left = click(2, { leftButton: true, rightButton: false });
			mouse.down(left);
			mouse.up(left);
			await timeout(0);

			assert.deepStrictEqual({ afterRightClick, afterLeftClick: { menus, events } }, {
				afterRightClick: {
					menus: [`menu:${MenuId.CommentGlyphContext.id}`, 'shown:workbench.action.collapseAllComments,workbench.action.expandAllComments'],
					events: [],
				},
				afterLeftClick: {
					menus: [`menu:${MenuId.CommentGlyphContext.id}`, 'shown:workbench.action.collapseAllComments,workbench.action.expandAllComments'],
					events: ['action:test:startThread:0', 'template:[2,1 -> 2,1]'],
				},
			});
		}, { menuService, contextMenuService });
	});

	test('keeps the widgets of the threads that are still shown when the comments are computed again', async () => {
		const [first, second, third] = [1, 2, 3].map(createThread);
		let threads = [first, second];
		await withCommentWidgets(() => threads, () => Promise.resolve(), async (recompute, events) => {
			threads = [first, third];
			await recompute();

			assert.deepStrictEqual(events, ['display:thread-1', 'display:thread-2', 'dispose:thread-2', 'update:thread-1', 'display:thread-3']);
		});
	});

	test('shows each thread once when newer comments replace the comments that it is showing', async () => {
		// Displaying a thread's widget waits until the test lets it finish.
		const display = new DeferredPromise<void>();
		const threads = [1, 2].map(createThread);
		await withCommentWidgets(() => threads, () => display.p, async (recompute, events) => {
			await recompute();
			display.complete();
			await timeout(0);

			assert.deepStrictEqual(events, ['display:thread-1', 'display:thread-1', 'dispose:thread-1', 'display:thread-2']);
		});
	});

	test('shows a thread once when it is added while the comments are computed again', async () => {
		let display = Promise.resolve();
		const thread = createThread(1);
		let threads: CommentThread<IRange>[] = [];
		await withCommentWidgets(() => threads, () => display, async (recompute, events, add) => {
			// Displaying the thread waits until the test lets it finish.
			const gate = new DeferredPromise<void>();
			display = gate.p;
			threads = [thread];
			add(thread);
			await timeout(0);
			await recompute();
			gate.complete();
			await timeout(0);

			assert.deepStrictEqual(events, ['display:thread-1', 'display:thread-1', 'dispose:thread-1']);
		});
	});

	test('updates a thread that changes while its widget is being displayed', async () => {
		let display = Promise.resolve();
		const thread = createThread(1);
		await withCommentWidgets(() => [], () => display, async (_recompute, events, add, change) => {
			const gate = new DeferredPromise<void>();
			display = gate.p;
			add(thread);
			await timeout(0);
			change(thread);
			await timeout(0);
			gate.complete();
			await timeout(0);

			assert.deepStrictEqual(events, ['display:thread-1', 'update:thread-1']);
		});
	});

	test('removes the listeners of a widget when its thread is removed', async () => {
		const onDidChangeExpandedState = store.add(new Emitter<boolean>());
		const onDidClose = store.add(new Emitter<ReviewZoneWidget | undefined>());
		const thread = createThread(1);
		await withCommentWidgets(() => [], () => Promise.resolve(), async (_recompute, events, add, _change, _editor, _controller, _mouse, remove) => {
			const hasListeners = () => [onDidChangeExpandedState.hasListeners(), onDidClose.hasListeners()];
			add(thread);
			await timeout(0);
			const whileShown = hasListeners();
			remove(thread);
			await timeout(0);

			assert.deepStrictEqual({ events, whileShown, afterRemoval: hasListeners() }, {
				events: ['display:thread-1', 'dispose:thread-1'],
				whileShown: [true, true],
				afterRemoval: [false, false],
			});
		}, { onDidChangeExpandedState, onDidClose });
	});

	test('keeps a new comment on the selected code of a line that has a comment at the edge of the commenting range', async () => {
		await withCommentWidgets(() => [], () => Promise.resolve(), async (_recompute, events, _add, _change, editor, controller) => {
			// The glyph of a comment on the first line of the commenting range, which shows no button to add another.
			const glyph = new CommentGlyphWidget(editor, 1);
			try {
				editor.setSelection(new Selection(1, 1, 1, 5));
				await controller.addCommentAtLine(editor.getSelection(), undefined);
			} finally {
				glyph.dispose();
			}

			assert.deepStrictEqual(events.filter(event => event.startsWith('template:')), ['template:[1,1 -> 1,5]']);
		});
	});

	test('logs that a thread is started when a comment is added', async () => {
		await withCommentWidgets(() => [], () => Promise.resolve(), async (_recompute, events, _add, _change, editor, controller) => {
			editor.setSelection(new Selection(2, 1, 2, 1));
			await controller.addCommentAtLine(editor.getSelection(), undefined);

			assert.deepStrictEqual(events, ['action:test:startThread:0', 'template:[2,1 -> 2,1]']);
		});
	});

	test('logs the thread style trigger once an editor window shows a thread, in either style, unless the user chose the style', async () => {
		const triggers = async (threads: readonly CommentThread<IRange>[], options: { isAgentsWindow?: boolean; assignedSettings?: Record<string, unknown>; userSettings?: Record<string, unknown> }) => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			await withCommentWidgets(() => threads, () => Promise.resolve(), async () => { }, { ...options, telemetryService });
			return telemetryService.triggers;
		};
		const trigger = [`config.${COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING}`];

		assert.deepStrictEqual({
			inline: await triggers([createThread(1)], { assignedSettings: { [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: 'inline' } }),
			floating: await triggers([createThread(1)], { assignedSettings: { [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: 'floating' } }),
			onlyCommentingRanges: await triggers([], { assignedSettings: { [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: 'floating' } }),
			chosenByUser: await triggers([createThread(1)], { userSettings: { [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: 'floating' } }),
			agentsWindow: await triggers([createThread(1)], { isAgentsWindow: true, assignedSettings: { [COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: 'floating' } }),
		}, {
			inline: trigger,
			floating: trigger,
			onlyCommentingRanges: [],
			chosenByUser: [],
			agentsWindow: [],
		});
	});

	test('shows comments in the Agents window only while its setting is enabled', async () => {
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: false });
		const contextKeyService = new MockContextKeyService();
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		const commentService = new class extends mock<ICommentService>() {
			override readonly isCommentingEnabled = true;
			override readonly onDidDeleteDataProvider = Event.None;
			override readonly onDidSetDataProvider = Event.None;
			override readonly onDidUpdateCommentingRanges = Event.None;
			override readonly onDidSetResourceCommentInfos = Event.None;
			override readonly onDidChangeCommentingEnabled = Event.None;
			override readonly onDidUpdateCommentThreads = Event.None;
			override readonly onDidChangeCurrentCommentThread = Event.None;
			override getDocumentComments(resource: URI): Promise<ICommentInfo[]> {
				return Promise.resolve([{ uniqueOwner: 'test', threads: [], commentingRanges: { resource, ranges: [new Range(1, 1, 2, 1)], fileComments: false } }]);
			}
			override resourceHasCommentingRanges(): boolean {
				return false;
			}
			override registerContinueOnCommentProvider(): IDisposable {
				return Disposable.None;
			}
		}();
		const services = new ServiceCollection(
			[ICommentService, commentService],
			[IConfigurationService, configurationService],
			[IContextKeyService, contextKeyService],
			[IContextMenuService, new class extends mock<IContextMenuService>() { }()],
			[IMenuService, new class extends mock<IMenuService>() { }()],
			[IQuickInputService, new class extends mock<IQuickInputService>() { }()],
			[IViewsService, new class extends mock<IViewsService>() { }()],
			[IEditorService, new class extends mock<IEditorService>() { }()],
			[IUriIdentityService, new class extends mock<IUriIdentityService>() { }()],
		);

		await withAsyncTestCodeEditor(['line 1', 'line 2', 'line 3'], { serviceCollection: services }, async (editor, _viewModel, instantiationService) => {
			const getState = () => ({
				hasCommentingRanges: editor.getModel().getAllDecorations().some(decoration => decoration.options.description === 'commenting-range-decorator'),
				reservesSpace: editor.getRawOptions().extraEditorClassName?.split(' ').includes('inline-comment') ?? false,
			});
			const setEnabled = async (enabled: boolean) => {
				configurationService.setUserConfiguration(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === AGENTS_WINDOW_EDITOR_COMMENTS_SETTING }));
				await timeout(0);
			};

			const controller = instantiationService.createInstance(CommentController, editor);
			try {
				await timeout(0);
				const initiallyDisabled = getState();
				await setEnabled(true);
				const enabled = getState();
				await setEnabled(false);

				assert.deepStrictEqual({ initiallyDisabled, enabled, disabled: getState() }, {
					initiallyDisabled: { hasCommentingRanges: false, reservesSpace: false },
					enabled: { hasCommentingRanges: true, reservesSpace: true },
					disabled: { hasCommentingRanges: false, reservesSpace: false },
				});
			} finally {
				controller.dispose();
			}
		});
	});
});
