/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, Dimension } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, derivedObservableWithWritableCache, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DocumentDiffItemViewModel, MultiDiffEditorViewModel } from '../../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { MultiDiffEditorWidget } from '../../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import { DiffEditorViewMode } from '../../../../../editor/common/config/editorOptions.js';
import { IMenuService, isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { REPOSITORY_PICKER_ACTION_ID } from '../../../../../workbench/contrib/sessionChanges/browser/changesRepositoryPicker.js';
import { VERSIONS_PICKER_ACTION_ID } from '../../../../../workbench/contrib/sessionChanges/browser/changesView.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IDiffEditorOptionsService, SessionsWordWrap } from '../../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { SessionChangesEditor } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { MultiDiffEditorWithFileListWidget } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorWithFileListWidget.js';
import { MultiDiffEditorFileList } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorFileList.js';
import { FocusFileListAction } from '../../../../../workbench/contrib/multiDiffEditor/browser/actions.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ChangesViewMode, SessionChangesEditorFileListContext, toggleSessionChangesTestFilesSeparated } from '../../../../../workbench/contrib/sessions/common/changes.js';
import { ChangesMultiDiffSourceResolver } from '../../../../../workbench/contrib/sessionChanges/browser/changesMultiDiffSourceResolver.js';
import { IMultiDiffSourceResolver, IMultiDiffSourceResolverService } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { TextFileOperationError, TextFileOperationResult } from '../../../../../workbench/services/textfile/common/textfiles.js';
import { isMultiDiffEditorFileListHost, MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext, toggleMultiDiffEditorFileList } from '../../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ISessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { ITestSessionWithChat, stubSessionHosts } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChangesSessionObservables, IChangesViewService } from '../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISession, ISessionFileChange, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { emptyProgressRunner, IEditorProgressService, IProgressRunner, LongRunningOperation } from '../../../../../platform/progress/common/progress.js';
import { ProgressBar } from '../../../../../base/browser/ui/progressbar/progressbar.js';
import { EditorProgressIndicator } from '../../../../../workbench/services/progress/browser/progressIndicator.js';
import { IEditorGroupView } from '../../../../../workbench/browser/parts/editor/editor.js';
import { IGroupModelChangeEvent } from '../../../../../workbench/common/editor/editorGroupModel.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { InMemoryTextModelService } from '../../../../../editor/common/services/inMemoryTextModelService.js';
import { RefCounted } from '../../../../../editor/browser/widget/diffEditor/utils.js';
import { DiffItemSource, IDocumentDiffItem } from '../../../../../editor/browser/widget/multiDiffEditor/model.js';
import { Emitter, Event, ValueWithChangeEvent } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { EditorPane } from '../../../../../workbench/browser/parts/editor/editorPane.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { GroupModelChangeKind, IMatchEditorOptions, IUntypedEditorInput } from '../../../../../workbench/common/editor.js';
import '../../../../../editor/browser/widget/multiDiffEditor/style.css';
import '../../../../../workbench/contrib/sessionChanges/browser/media/sessionChangesEditor.css';
// The changeset picker, as the Agents window registers it; the editor window registers the same
import '../../browser/changesView.contribution.js';
import '../../browser/changesRepositoryPicker.contribution.js';
import '../../../../../workbench/contrib/sessionChanges/browser/changesEditorActions.js';
import { ActiveEditorContext } from '../../../../../workbench/common/contextkeys.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { DiffEditorWidget } from '../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ISCMViewService } from '../../../../../workbench/contrib/scm/common/scm.js';

suite('SessionChangesEditor empty state layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('centers before resize observers run after initial layout, resizing, and restoring empty content', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		});
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
		}());
		const agentLayoutService = {
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
		};
		instantiationService.stub(IAgentWorkbenchLayoutService, agentLayoutService);
		instantiationService.stub(ISessionsHostLayoutService, agentLayoutService);
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() { }());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		const loading = observableValue('loading', false);
		const model = new class extends mock<MultiDiffEditorViewModel>() {
			override readonly isLoading = loading;
			override readonly items = constObservable([]);
		}();
		const viewModel = observableValue<MultiDiffEditorViewModel | undefined>('viewModel', model);
		const diffWidget = {
			viewModel,
			onDidChangeActiveControl: Event.None,
			setPaddingBottom() { },
			setVariant() { },
			setDiffLayoutOptions() { },
			layout() { },
			dispose() { },
		};
		instantiationService.stubInstance(MultiDiffEditorWidget, diffWidget);
		instantiationService.stubInstance(MultiDiffEditorWithFileListWidget, {
			multiDiffEditorWidget: diffWidget as unknown as MultiDiffEditorWidget,
			isFileListVisible: observableValue('fileListVisible', false),
			hasFileListFocus() { return false; },
			layout() { },
			dispose() { },
		});
		const group = append(mainWindow.document.body, $('.editor-group-container'));
		group.style.cssText = 'height: 0; width: 400px; --vscode-spacing-size160: 16px; --vscode-spacing-size240: 24px; --vscode-spacing-size280: 28px;';
		store.add(toDisposable(() => group.remove()));
		const header = append(group, $('div'));
		header.style.height = '35px';
		const parent = append(group, $('.editor-instance'));
		parent.style.height = '365px';
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		const container = parent.querySelector<HTMLElement>('.session-changes-editor-empty-state')!;
		const content = container.querySelector<HTMLElement>('.sessions-empty-state-content')!;
		const actions = container.querySelector<HTMLElement>('.changes-empty-state-actions')!;
		const status = container.querySelector<HTMLElement>('.sessions-empty-state-description')!;
		const initialTranslate = content.style.translate;
		const results = [];
		for (const height of [400, 640, 260, 400]) {
			for (const headerHeight of [35, 28]) {
				group.style.height = `${height}px`;
				header.style.height = `${headerHeight}px`;
				parent.style.height = `${height - headerHeight}px`;
				editor.layout(new Dimension(400, height - headerHeight));
				for (const restored of [false, true]) {
					if (restored) {
						loading.set(true, undefined);
						group.style.height = `${height + 100}px`;
						parent.style.height = `${height + 100 - headerHeight}px`;
						loading.set(false, undefined);
					}
					const bounds = group.getBoundingClientRect();
					results.push({
						height, headerHeight, restored,
						visible: !container.hidden,
						aligned: Math.abs(actions.getBoundingClientRect().top - (bounds.top + bounds.bottom) / 2 + 42) < 1,
						statusAboveActions: status.getBoundingClientRect().bottom < actions.getBoundingClientRect().top,
						insideEditor: content.getBoundingClientRect().top >= container.getBoundingClientRect().top
							&& content.getBoundingClientRect().bottom <= container.getBoundingClientRect().bottom,
					});
				}
			}
		}
		assert.deepStrictEqual({ initialTranslate, results }, {
			initialTranslate: '',
			results: results.map(result => ({
				...result, visible: true, aligned: true, statusAboveActions: true, insideEditor: true,
			})),
		});
	});
});

suite('SessionChangesEditor spacing', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the leading Changes card keeps the gap of the cards between them above it, as in other editors', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		root.style.cssText = '--vscode-spacing-size40: 4px; --vscode-spacing-size80: 8px; --vscode-spacing-size320: 32px; --vscode-strokeThickness: 1px;';
		store.add(toDisposable(() => root.remove()));
		const results = [];
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const changesEditor of [true, false]) {
				const body = append(root, $(changesEditor ? '.session-changes-editor-body' : '.other-editor-body'));
				for (const cards of [true, false]) {
					const widget = append(body, $('.monaco-component.multiDiffEditor.multiDiffEditor-compact'));
					widget.classList.toggle('multiDiffEditor-card', cards);
					for (const first of [true, false]) {
						const entry = append(widget, $('.multiDiffEntry'));
						entry.classList.toggle('first-diff-entry', first);
						const header = append(entry, $('.header'));
						header.setAttribute('aria-expanded', 'true');
						const content = append(header, $('.header-content'));
						for (const sticky of [false, true]) {
							header.classList.toggle('shadow', sticky);
							results.push({
								theme, changesEditor, cards, first, sticky,
								topMargin: mainWindow.getComputedStyle(content).marginTop,
							});
						}
					}
				}
				body.remove();
			}
			root.classList.remove(theme);
		}
		assert.deepStrictEqual(results, results.map(result => ({
			...result,
			topMargin: result.cards && !result.sticky ? '4px' : '0px',
		})));
	});

	test('the leading card keeps the diff body at the same offset when its header becomes sticky', () => {
		const container = append(mainWindow.document.body, $('.session-changes-editor-body'));
		container.style.cssText = '--vscode-spacing-size40: 4px; --vscode-spacing-size80: 8px; --vscode-spacing-size320: 32px; --vscode-strokeThickness: 1px;';
		store.add(toDisposable(() => container.remove()));
		const widget = append(container, $('.monaco-component.multiDiffEditor.multiDiffEditor-compact.multiDiffEditor-card'));
		widget.style.cssText = 'width: 800px; height: 120px;';
		const content = append(widget, $('div'));
		const entry = append(content, $('.multiDiffEntry.first-diff-entry'));
		entry.style.cssText = 'position: absolute; width: 800px; height: 1000px;';
		const header = append(entry, $('.header'));
		header.setAttribute('aria-expanded', 'true');
		const headerContent = append(header, $('.header-content'));
		const body = append(entry, $('.editorParent'));
		const results = [];
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			container.classList.add(theme);
			for (const top of [0, 10, 0]) {
				header.style.transform = `translateY(${top}px)`;
				header.classList.toggle('shadow', top > 0);
				results.push({
					theme, top,
					sticky: header.classList.contains('shadow'),
					headerFlowHeight: headerContent.offsetHeight + Number.parseFloat(mainWindow.getComputedStyle(headerContent).marginTop),
					bodyOffset: body.getBoundingClientRect().top - entry.getBoundingClientRect().top,
				});
			}
			container.classList.remove(theme);
		}
		assert.deepStrictEqual(results, ['vs', 'vs-dark', 'hc-black', 'hc-light'].flatMap(theme =>
			[0, 10, 0].map(top => ({ theme, top, sticky: top > 0, headerFlowHeight: 36, bodyOffset: 36 }))));
	});
});

suite('SessionChangesEditor changed files list', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the changed files list only while its host enables it, with a header border that the list continues, until the user hides it', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const parent = append(mainWindow.document.body, $('.editor-instance'));
		parent.style.cssText = '--vscode-strokeThickness: 1px; --vscode-multiDiffEditor-border: rgb(1, 2, 3);';
		store.add(toDisposable(() => parent.remove()));
		// The host, such as an editor part, owns a scoped context key service that the editors in it inherit.
		const hostContextKeyService = store.add(store.add(new ContextKeyService(instantiationService.get(IConfigurationService))).createScoped(parent));
		instantiationService.stub(IContextKeyService, hostContextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() { }());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		instantiationService.stubInstance(MultiDiffEditorWidget, {
			viewModel: observableValue<MultiDiffEditorViewModel | undefined>('viewModel', undefined),
			onDidChangeActiveControl: Event.None,
			setPaddingBottom() { },
			setVariant() { },
			setDiffLayoutOptions() { },
			layout() { },
			dispose() { },
		});
		const calls: string[] = [];
		instantiationService.stubInstance(MultiDiffEditorFileList, {
			layout() { },
			focus() { calls.push('focus'); },
			setVisible() { },
			dispose() { },
		});
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.setVisible(true);
		editor.layout(new Dimension(800, 400));
		const body = parent.querySelector<HTMLElement>('.session-changes-editor-body')!;
		const read = () => {
			const headerBorder = mainWindow.getComputedStyle(body, '::before');
			return {
				available: hostContextKeyService.getContextKeyValue(MultiDiffEditorFileListAvailableContext.key),
				shown: hostContextKeyService.getContextKeyValue(MultiDiffEditorFileListEnabledContext.key),
				focusFileListInCommandPalette: hostContextKeyService.contextMatchesRules(new FocusFileListAction().desc.precondition),
				headerBorder: body.classList.contains('file-list-visible') ? `${headerBorder.top} ${headerBorder.height} ${headerBorder.backgroundColor}` : 'none',
			};
		};

		const off = read();
		editor.focusFileList();
		const focusedWhileOff = { ...read(), calls: [...calls] };
		const hostFileList = SessionChangesEditorFileListContext.bindTo(hostContextKeyService);
		hostFileList.set(true);
		const on = read();
		toggleMultiDiffEditorFileList(instantiationService.get(IStorageService));
		const hidden = read();
		editor.focusFileList();
		const focused = { ...read(), calls: [...calls] };
		hostFileList.reset();
		const offAgain = read();
		// While another editor of its group is active, it leaves the keys it shares with that editor to it.
		editor.setVisible(false);
		hostFileList.set(true);
		const hiddenPane = read();
		editor.setVisible(true);
		const shownPane = read();

		const hiddenList = { available: true, shown: false, focusFileListInCommandPalette: true, headerBorder: 'none' };
		const noList = { available: false, shown: false, focusFileListInCommandPalette: false, headerBorder: 'none' };
		const list = { available: true, shown: true, focusFileListInCommandPalette: true, headerBorder: '-1px 1px rgb(1, 2, 3)' };
		assert.deepStrictEqual({ off, focusedWhileOff, on, hidden, focused, offAgain, hiddenPane: hiddenPane.available, shownPane, host: isMultiDiffEditorFileListHost(editor) }, {
			off: noList,
			focusedWhileOff: { ...noList, calls: [] },
			on: list,
			hidden: hiddenList,
			focused: { ...list, calls: ['focus'] },
			offAgain: noList,
			hiddenPane: false,
			shownPane: list,
			host: true,
		});
	});

	test('hides the changed files list while it shows its empty state, as Toggle Details keeps the choice of the user', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const hostContextKeyService = store.add(store.add(new ContextKeyService(instantiationService.get(IConfigurationService))).createScoped(parent));
		instantiationService.stub(IContextKeyService, hostContextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() { }());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		instantiationService.stub(ISCMViewService, new class extends mock<ISCMViewService>() {
			override readonly showStructuralDiff = constObservable(false);
		}());
		const items = observableValue<readonly DocumentDiffItemViewModel[]>('items', []);
		const model = new class extends mock<MultiDiffEditorViewModel>() {
			override readonly isLoading = observableValue('loading', false);
			override readonly items = items;
			override readonly activeDiffItem = derivedObservableWithWritableCache<DocumentDiffItemViewModel | undefined>(this, () => undefined);
		}();
		instantiationService.stubInstance(MultiDiffEditorWidget, {
			viewModel: observableValue<MultiDiffEditorViewModel | undefined>('viewModel', model),
			currentDiffItem: constObservable<DocumentDiffItemViewModel | undefined>(undefined),
			onDidChangeActiveControl: Event.None,
			setPaddingBottom() { },
			setVariant() { },
			setDiffLayoutOptions() { },
			layout() { },
			dispose() { },
		});
		SessionChangesEditorFileListContext.bindTo(hostContextKeyService).set(true);
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.setVisible(true);
		editor.layout(new Dimension(800, 400));
		const body = parent.querySelector<HTMLElement>('.session-changes-editor-body')!;
		const read = () => ({
			emptyState: body.classList.contains('has-empty-state'),
			fileList: body.classList.contains('file-list-visible'),
			toggleDetailsChecked: hostContextKeyService.getContextKeyValue(MultiDiffEditorFileListEnabledContext.key),
		});

		const item = upcastPartial<DocumentDiffItemViewModel>({ modifiedUri: URI.file('/test.txt'), getKey: () => 'test' });
		const empty = read();
		items.set([item], undefined);
		const withChanges = read();
		const listContainer = parent.querySelector<HTMLElement>('.multi-diff-editor-with-file-list-files')!;
		editor.focusFileList();
		assert.ok(listContainer.contains(mainWindow.document.activeElement));
		items.set([], undefined);
		const emptyAgain = read();
		const emptyActions = parent.querySelector<HTMLElement>('.changes-empty-state-actions')!;
		const focusedAction = mainWindow.document.activeElement === emptyActions.querySelector('a.action-label');

		items.set([item], undefined);
		const outsideFocus = append(parent, $('button'));
		outsideFocus.focus();
		items.set([], undefined);
		const outsideFocusPreserved = mainWindow.document.activeElement === outsideFocus;

		assert.deepStrictEqual({ empty, withChanges, emptyAgain, focusedAction, outsideFocusPreserved }, {
			empty: { emptyState: true, fileList: false, toggleDetailsChecked: true },
			withChanges: { emptyState: false, fileList: true, toggleDetailsChecked: true },
			emptyAgain: { emptyState: true, fileList: false, toggleDetailsChecked: true },
			focusedAction: true,
			outsideFocusPreserved: true,
		});
	});

	test('keeps embedded file list and diff order aligned when Separate Test Files is enabled', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const hostContextKeyService = store.add(store.add(new ContextKeyService(instantiationService.get(IConfigurationService))).createScoped(parent));
		instantiationService.stub(IContextKeyService, hostContextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override show(): IProgressRunner { return emptyProgressRunner; }
		}());
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService(false));
		instantiationService.stub(ISCMViewService, new class extends mock<ISCMViewService>() {
			override readonly showStructuralDiff = constObservable(false);
		}());
		instantiationService.stub(ITextModelService, new class extends InMemoryTextModelService {
			override createModelReference(): Promise<never> {
				return Promise.reject(new TextFileOperationError('binary', TextFileOperationResult.FILE_IS_BINARY));
			}
		}(instantiationService.get(IModelService)));

		const sessionResource = URI.parse('agent-host:order-test');
		const sourceUri = URI.parse('changes-multi-diff-source:order-test');
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		const changes: readonly ISessionFileChange[] = [
			upcastPartial<ISessionFileChange>({ uri: URI.file('/workspace/a.test.ts'), modifiedUri: URI.file('/workspace/a.test.ts') }),
			upcastPartial<ISessionFileChange>({ uri: URI.file('/workspace/z.ts'), modifiedUri: URI.file('/workspace/z.ts') }),
		];
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = constObservable<URI | undefined>(sessionResource);
			override readonly activeSessionChangesObs = constObservable(changes);
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionLoadingObs = constObservable(false);
			override readonly viewModeObs = constObservable(ChangesViewMode.List);
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override getSessionResource() { return sessionResource; }
			override getChatResource() { return undefined; }
			override getChangesEditorFileCount() { return constObservable(changes.length); }
		}());
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: Event.None,
			getSession: () => undefined,
		}));
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		let resolver: IMultiDiffSourceResolver | undefined;
		instantiationService.stub(IMultiDiffSourceResolverService, new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(value: IMultiDiffSourceResolver) {
				resolver = value;
				return Disposable.None;
			}
			override resolve(uri: URI) { return resolver!.resolveDiffSource(uri); }
		}());
		store.add(instantiationService.createInstance(ChangesMultiDiffSourceResolver));
		toggleSessionChangesTestFilesSeparated(instantiationService.get(IStorageService));

		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.setVisible(true);
		editor.layout(new Dimension(800, 400));

		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, sourceUri));
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const viewModel = await input.getViewModel();
		await waitForState(viewModel.items, items => items.length === 2);
		const diffOrder = () => viewModel.items.get().map(item => item.modifiedUri!.path);
		const fileListOrder = () => Array.from(parent.querySelectorAll('.multi-diff-file-list-item .label-name')).map(el => el.textContent);

		const withoutFileList = diffOrder();
		const hostFileList = SessionChangesEditorFileListContext.bindTo(hostContextKeyService);
		hostFileList.set(true);
		await viewModel.waitForDiffOr1s();
		editor.layout(new Dimension(800, 400));
		const withFileList = { diffs: diffOrder(), sidebar: fileListOrder() };
		hostFileList.reset();
		await viewModel.waitForDiffOr1s();
		const afterDisablingFileList = diffOrder();
		editor.clearInput();

		assert.deepStrictEqual({ withoutFileList, withFileList, afterDisablingFileList }, {
			withoutFileList: ['/workspace/z.ts', '/workspace/a.test.ts'],
			withFileList: {
				diffs: ['/workspace/a.test.ts', '/workspace/z.ts'],
				sidebar: ['a.test.ts', 'z.ts'],
			},
			afterDisablingFileList: ['/workspace/z.ts', '/workspace/a.test.ts'],
		});
	});
});

suite('SessionChangesEditor header', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let headerContextKeyService: IContextKeyService | undefined;

	function createHeader(host: Partial<ISessionsHostLayoutService>, aiEnabled: boolean, activeControl?: Partial<DiffEditorWidget>): HTMLElement {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const hostContextKeyService = store.add(store.add(new ContextKeyService(instantiationService.get(IConfigurationService))).createScoped(parent));
		hostContextKeyService.createKey(ChatContextKeys.enabled.key, aiEnabled);
		hostContextKeyService.createKey(ActiveEditorContext.key, SessionChangesEditor.ID);
		headerContextKeyService = hostContextKeyService;
		instantiationService.stub(IContextKeyService, hostContextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		// The header's actions read the changes of the active session, of which there are none
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = constObservable(undefined);
			override readonly activeSessionTypeObs = constObservable(undefined);
			override readonly activeSessionIsVirtualWorkspaceObs = constObservable(false);
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionChangesetsLoadingObs = constObservable(false);
			override readonly activeSessionChangesetsObs = constObservable(undefined);
			override readonly activeSessionChangesetObs = constObservable(undefined);
			override readonly activeSessionChangesetLoadingObs = constObservable(false);
			override readonly activeSessionChangesetOperationsObs = constObservable([]);
			override readonly activeSessionChangesObs = constObservable([]);
			override readonly activeSessionLoadingObs = constObservable(false);
			override readonly activeSessionChangesSummaryObs = constObservable(undefined);
			override readonly activeSessionStateObs = constObservable(undefined);
			override getSessionChanges() {
				return upcastPartial<IChangesSessionObservables>({
					resourceObs: constObservable(undefined), changesObs: constObservable([]), changesetObs: constObservable(undefined), changesetsObs: constObservable(undefined),
					changesetOperationsObs: constObservable([]), changesetsLoadingObs: constObservable(false), changesetLoadingObs: constObservable(false), loadingObs: constObservable(false),
					stateObs: constObservable(undefined), changesSummaryObs: constObservable(undefined), hasGitRepositoryObs: constObservable(false),
					operationsChangesetObs: constObservable(undefined), repositoriesObs: constObservable([]), repositoryObs: constObservable(undefined),
				});
			}
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, ...host });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() { }());
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, getSession: () => undefined }));
		instantiationService.stub(IGitHubService, upcastPartial<IGitHubService>({
			keepSessionPullRequestCurrent: () => Disposable.None,
			getSessionPullRequest: () => upcastPartial<ReturnType<IGitHubService['getSessionPullRequest']>>({ pullRequestCIObs: constObservable(undefined) }),
		}));
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		instantiationService.stubInstance(MultiDiffEditorWidget, {
			viewModel: observableValue<MultiDiffEditorViewModel | undefined>('viewModel', undefined),
			onDidChangeActiveControl: Event.None,
			getActiveControl: () => activeControl as DiffEditorWidget | undefined,
			setPaddingBottom() { },
			setVariant() { },
			setDiffLayoutOptions() { },
			layout() { },
			dispose() { },
		});
		instantiationService.stubInstance(MultiDiffEditorFileList, {
			layout() { },
			setVisible() { },
			dispose() { },
		});
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		return parent;
	}

	function headerOf(host: Partial<ISessionsHostLayoutService>, aiEnabled: boolean) {
		const header = createHeader(host, aiEnabled).querySelector('.session-changes-editor-header-left');
		return header ? [...header.querySelectorAll('.action-label')].map(label => label.getAttribute('aria-label')) : 'none';
	}

	test('draws its own header with the changeset picker only where the editor part around it does not, such as in an editor window, and not with AI disabled', () => {
		assert.deepStrictEqual({
			agentsWindow: headerOf({}, true),
			editorWindow: headerOf({ editorPartDrawsEditorHeaders: false }, true),
			editorWindowWithoutAI: headerOf({ editorPartDrawsEditorHeaders: false }, false),
		}, {
			agentsWindow: 'none',
			editorWindow: ['Versions'],
			editorWindowWithoutAI: [],
		});
	});

	test('the Agents window on desktop and web offers the changeset and repository pickers in the headers of the Changes editor and its files', () => {
		const pickersIn = (menu: MenuId) => [...new Set(MenuRegistry.getMenuItems(menu).filter(isIMenuItem).map(item => item.command.id).filter(id => id === VERSIONS_PICKER_ACTION_ID || id === REPOSITORY_PICKER_ACTION_ID))].sort();
		assert.deepStrictEqual({
			editor: pickersIn(Menus.SessionsEditorHeaderPrimary),
			file: pickersIn(MenuId.ChatEditingSessionChangesFileHeaderToolbar),
		}, {
			editor: [VERSIONS_PICKER_ACTION_ID, REPOSITORY_PICKER_ACTION_ID].sort(),
			file: [VERSIONS_PICKER_ACTION_ID, REPOSITORY_PICKER_ACTION_ID].sort(),
		});
	});

	test('in an editor window, the right of its header shows its More Actions beside the operations of its changeset, also while its changeset has no operations', () => {
		const right = createHeader({ editorPartDrawsEditorHeaders: false, editorsBindSessionContext: true }, true).querySelector('.session-changes-editor-header-right')!;
		assert.deepStrictEqual([...right.children].map(child => ({
			className: child.className,
			hidden: (child as HTMLElement).style.display === 'none',
			actions: [...child.querySelectorAll('.action-label')].map(label => label.getAttribute('aria-label')),
		})), [
			{ className: 'session-changes-editor-header-operations changes-actions-bar', hidden: true, actions: [] },
			{ className: 'session-changes-editor-header-actions', hidden: false, actions: ['More Actions...'] },
		]);
	});

	test('in an editor window, the Diff View of its header shows the layout of its active diff, as its diffs do', () => {
		const diffViewOf = (renderSideBySide: boolean, temporaryInline: boolean) => {
			const root = createHeader({ editorPartDrawsEditorHeaders: false, editorsBindSessionContext: true }, true, {
				renderSideBySideInAutomaticMode: constObservable(renderSideBySide),
				temporaryInlineMode: constObservable(temporaryInline),
			});
			const context = headerContextKeyService!.getContext(root.getElementsByClassName('session-changes-editor-header-actions')[0] as HTMLElement);
			return {
				automaticSideBySide: context.getValue(EditorContextKeys.diffEditorAutomaticRenderSideBySide.key),
				temporaryInline: context.getValue(EditorContextKeys.diffEditorTemporaryInlineMode.key),
			};
		};
		assert.deepStrictEqual({ wide: diffViewOf(true, false), narrow: diffViewOf(false, true) }, {
			wide: { automaticSideBySide: true, temporaryInline: false },
			narrow: { automaticSideBySide: false, temporaryInline: true },
		});
	});
});

suite('SessionChangesEditor disposal', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the diffs it shows do not render again as they dispose, such as with the services they render with disposed', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() { }());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		// The real diffs, as the multi-diff editor's tests create them
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() { }());
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService(false));
		instantiationService.stub(ITextModelService, instantiationService.createInstance(InMemoryTextModelService));
		// Instantiation services that dispose as the workbench's do, which those of the test services do not
		const editorInstantiationService = store.add(new InstantiationService(new ServiceCollection(), false, instantiationService));

		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const editor = store.add(editorInstantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.layout(new Dimension(800, 400));
		const widget = (editor as unknown as { widget: MultiDiffEditorWidget }).widget;
		const documents = [URI.file('/repo/added.png'), URI.file('/repo/other.png')].map(modified => store.add(RefCounted.createOfNonDisposable<IDocumentDiffItem>({ original: undefined, modified: new DiffItemSource(modified, undefined) }, { dispose() { } })));
		const viewModel = store.add(widget.createViewModel({ documents: ValueWithChangeEvent.const(documents) }));
		await waitForState(viewModel.items, items => items.length === documents.length);
		widget.setViewModel(viewModel, { preserveFocus: true });
		await waitForState(viewModel.isLoading, isLoading => !isLoading);

		const errors: string[] = [];
		const handler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(String(error)));
		try {
			editor.dispose();
		} finally {
			setUnexpectedErrorHandler(handler);
		}

		assert.deepStrictEqual(errors, []);
	});
});

suite('SessionChangesEditor input', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('lets go of what its input resolved only when no other group shows the input, such as the one its tab moved to, whose diffs would otherwise empty', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override readonly activeSessionUncommittedChangesCountObs = constObservable(0);
			override getChangesEditorFileCount() { return this.activeSessionUncommittedChangesCountObs; }
			override getSessionResource(): URI | undefined { return undefined; }
			override getChatResource(): URI | undefined { return undefined; }
		}());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('session-changes:/session')));
		const cleared: boolean[] = [];
		input.clear = () => { cleared.push(true); };
		const otherGroupShows = { value: true };
		const groups = [
			upcastPartial<IEditorGroup>({ id: 1, contains: () => false }),
			upcastPartial<IEditorGroup>({ id: 2, contains: (editor: EditorInput | IUntypedEditorInput, options?: IMatchEditorOptions) => otherGroupShows.value && editor === input && !!options?.strictEquals }),
		];
		Object.defineProperty(instantiationService.get(IEditorGroupsService), 'groups', { get: () => groups });
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		const clearWith = (shownElsewhere: boolean) => {
			otherGroupShows.value = shownElsewhere;
			cleared.length = 0;
			EditorPane.prototype.setInput.call(editor, input, undefined, {}, CancellationToken.None);
			editor.clearInput();
			return cleared.length;
		};

		assert.deepStrictEqual({ movedToAnotherGroup: clearWith(true), closed: clearWith(false) }, { movedToAnotherGroup: 0, closed: 1 });
	});

	test('in an ordinary floating auxiliary window of the Agents window, follows its input session so cross-session switches clear its action scope instead of targeting another session', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));

		const sessionAResource = URI.parse('session:a');
		const sessionBResource = URI.parse('session:b');
		const mainChatA = upcastPartial<IChat>({ resource: URI.parse('chat:a-main'), title: constObservable('Main A'), status: constObservable(SessionStatus.Completed) });
		const forkedChatA = upcastPartial<IChat>({ resource: URI.parse('chat:a-fork'), title: constObservable('Fork A'), status: constObservable(SessionStatus.Completed) });
		const activeChatA = observableValue<IChat>('activeChatA', mainChatA);
		const sessionA = upcastPartial<ITestSessionWithChat>({ sessionId: 'a', resource: sessionAResource, status: constObservable(SessionStatus.Completed), chats: constObservable([mainChatA, forkedChatA]), mainChat: constObservable(mainChatA), activeChat: activeChatA });
		const mainChatB = upcastPartial<IChat>({ resource: URI.parse('chat:b-main'), title: constObservable('Main B'), status: constObservable(SessionStatus.Completed) });
		const sessionB = upcastPartial<ITestSessionWithChat>({ sessionId: 'b', resource: sessionBResource, status: constObservable(SessionStatus.Completed), chats: constObservable([mainChatB]), mainChat: constObservable(mainChatB), activeChat: constObservable(mainChatB) });

		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', sessionA);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(resource: URI): ISession | undefined {
				return resource.toString() === sessionAResource.toString() ? sessionA : resource.toString() === sessionBResource.toString() ? sessionB : undefined;
			}
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionResourceObs = derived(reader => activeSession.read(reader)?.resource);
			override readonly activeSessionLoadingObs = constObservable(false);
			override getSessionChanges() {
				return upcastPartial<ReturnType<IChangesViewService['getSessionChanges']>>({
					changesObs: constObservable([]),
					hasGitRepositoryObs: constObservable(false),
					changesetLoadingObs: constObservable(false),
				});
			}
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override readonly activeSessionUncommittedChangesCountObs = constObservable(0);
			override getChangesEditorFileCount() { return this.activeSessionUncommittedChangesCountObs; }
			override getSessionResource(): URI | undefined { return sessionAResource; }
			override getChatResource(): URI | undefined { return undefined; }
		}());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());

		const floatingGroup = new TestEditorGroupView(2);
		floatingGroup.windowId = mainWindow.vscodeWindowId + 1;
		const mainGroup = new TestEditorGroupView(1);
		mainGroup.windowId = mainWindow.vscodeWindowId;

		const floatingEditor = store.add(instantiationService.createInstance(SessionChangesEditor, floatingGroup));
		const mainEditor = store.add(instantiationService.createInstance(SessionChangesEditor, mainGroup));
		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('session-changes:/session-a')));
		input.getViewModel = () => new Promise<MultiDiffEditorViewModel>(() => { });
		input.clear = () => { };
		void floatingEditor.setInput(input, undefined, {}, CancellationToken.None);
		await timeout(0);

		const onMainA = { session: floatingEditor.changesScope.session.get()?.sessionId, chat: floatingEditor.changesScope.chat.get()?.resource.toString() };
		activeChatA.set(forkedChatA, undefined);
		const onForkA = { session: floatingEditor.changesScope.session.get()?.sessionId, chat: floatingEditor.changesScope.chat.get()?.resource.toString() };
		activeSession.set(sessionB, undefined);
		const onSessionB = { session: floatingEditor.changesScope.session.get()?.sessionId, chat: floatingEditor.changesScope.chat.get()?.resource.toString() };

		assert.deepStrictEqual({
			floatingFollowsInput: floatingEditor.followsInputSession,
			mainFollowsInput: mainEditor.followsInputSession,
			onMainA,
			onForkA,
			onSessionB,
		}, {
			floatingFollowsInput: true,
			mainFollowsInput: false,
			onMainA: { session: 'a', chat: 'chat:a-main' },
			onForkA: { session: 'a', chat: 'chat:a-fork' },
			onSessionB: { session: undefined, chat: undefined },
		});
	});
});

suite('SessionChangesEditor chat changes observation', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the chat its input names observed while it has that input, also while the pane hides so its diffs and their view state stay, letting go as the input changes or clears or the editor closes', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionResourceObs = constObservable<URI | undefined>(undefined);
			override readonly activeSessionChangesetLoadingObs = constObservable(false);
			override getSessionChanges(): IChangesSessionObservables {
				return upcastPartial<IChangesSessionObservables>({ changesObs: constObservable([]), changesetLoadingObs: constObservable(false) });
			}
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		const sessionResource = URI.parse('agent-host:/session');
		const live = new Map<string, number>();
		const chat = (name: string) => upcastPartial<IChat>({
			resource: URI.parse(`agent-host-chat:/session/${name}`),
			title: constObservable(name),
			observeChanges: () => {
				live.set(name, (live.get(name) ?? 0) + 1);
				return toDisposable(() => live.set(name, live.get(name)! - 1));
			},
		});
		const chats = [chat('x'), chat('y')];
		const session = upcastPartial<ISession>({ sessionId: 'session', resource: sessionResource, chats: constObservable(chats) });
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(resource: URI): ISession | undefined { return resource.toString() === sessionResource.toString() ? session : undefined; }
		}());
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override readonly activeSessionUncommittedChangesCountObs = constObservable(0);
			override getChangesEditorFileCount() { return this.activeSessionUncommittedChangesCountObs; }
			override getSessionResource(): URI | undefined { return sessionResource; }
			override getChatResource(resource: URI): URI | undefined { return resource.path === '/session' ? undefined : chats.find(chat => chat.resource.path.endsWith(resource.path))?.resource; }
		}());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		const input = (path: string) => {
			const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse(`session-changes:${path}`)));
			input.getViewModel = () => new Promise<MultiDiffEditorViewModel>(() => { });
			input.clear = () => { };
			return input;
		};
		const [inputX, inputY, inputSession] = [input('/x'), input('/y'), input('/session')];
		const editor = store.add(instantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		const state = () => ({ x: live.get('x') ?? 0, y: live.get('y') ?? 0 });
		const show = async (input: SessionChangesEditorInput) => {
			void editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			return state();
		};

		editor.setVisible(true);
		const chatX = await show(inputX);
		const changedToChatY = await show(inputY);
		editor.setVisible(false);
		const hidden = state();
		editor.setVisible(true);
		const shownAgain = state();
		editor.clearInput();
		const cleared = state();
		const sessionLevel = await show(inputSession);
		const chatXAgain = await show(inputX);
		editor.dispose();

		assert.deepStrictEqual({ chatX, changedToChatY, hidden, shownAgain, cleared, sessionLevel, chatXAgain, closed: state() }, {
			chatX: { x: 1, y: 0 },
			changedToChatY: { x: 0, y: 1 },
			hidden: { x: 0, y: 1 },
			shownAgain: { x: 0, y: 1 },
			cleared: { x: 0, y: 0 },
			sessionLevel: { x: 0, y: 0 },
			chatXAgain: { x: 1, y: 0 },
			closed: { x: 0, y: 0 },
		});
	});
});

suite('SessionChangesEditor chat changes loading', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('while the chat its input names loads its changes, past the time setInput waits for them, shows progress in its editor group, not a bar of its own, rather than "No Changed Files", only while visible, and the empty state once loaded', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		const changesetLoading = observableValue('changesetLoading', true);
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionResourceObs = constObservable<URI | undefined>(undefined);
			override readonly activeSessionChangesetLoadingObs = constObservable(false);
			override getSessionChanges(): IChangesSessionObservables {
				return upcastPartial<IChangesSessionObservables>({ changesObs: constObservable([]), changesetLoadingObs: changesetLoading, hasGitRepositoryObs: constObservable(false) });
			}
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		const sessionResource = URI.parse('agent-host:/session');
		const chat = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/session/x'), title: constObservable('x') });
		const session = upcastPartial<ISession>({ sessionId: 'session', resource: sessionResource, chats: constObservable([chat]) });
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(): ISession | undefined { return session; }
		}());
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override readonly activeSessionUncommittedChangesCountObs = constObservable(0);
			override getChangesEditorFileCount() { return this.activeSessionUncommittedChangesCountObs; }
			override getSessionResource(): URI | undefined { return sessionResource; }
			override getChatResource(): URI | undefined { return chat.resource; }
		}());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		const groupProgressBar = store.add(new ProgressBar(append(mainWindow.document.body, $('.editor-group-progress'))));
		store.add(toDisposable(() => groupProgressBar.getContainer().remove()));
		const onDidGroupModelChange = store.add(new Emitter<IGroupModelChangeEvent>());
		const groupProgress = store.add(new EditorProgressIndicator(groupProgressBar, upcastPartial<IEditorGroupView>({ isEmpty: false, onDidModelChange: onDidGroupModelChange.event })));
		instantiationService.stub(IEditorProgressService, groupProgress);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService(false));
		instantiationService.stub(ITextModelService, instantiationService.createInstance(InMemoryTextModelService));
		const editorInstantiationService = store.add(new InstantiationService(new ServiceCollection(), false, instantiationService));

		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const editor = store.add(editorInstantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.layout(new Dimension(800, 400));
		const widget = (editor as unknown as { widget: MultiDiffEditorWidget }).widget;
		const viewModel = store.add(widget.createViewModel({ documents: ValueWithChangeEvent.const([]) }));
		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('session-changes:/x')));
		input.getViewModel = async () => viewModel;
		input.clear = () => { };
		const otherViewModel = store.add(widget.createViewModel({ documents: ValueWithChangeEvent.const([]) }));
		const otherInput = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('session-changes:/x?other')));
		otherInput.getViewModel = async () => otherViewModel;
		otherInput.clear = () => { };
		const shown = (selector: string) => {
			const element = parent.querySelector<HTMLElement>(selector);
			return !!element && !element.hidden && mainWindow.getComputedStyle(element).display !== 'none';
		};
		const groupOperation = store.add(new LongRunningOperation(groupProgress));
		/** Sets the input as its editor group does, which shows its own progress once setting it takes long. */
		const setInput = async (toSet: SessionChangesEditorInput) => {
			const operation = groupOperation.start(800);
			try {
				await editor.setInput(toSet, undefined, {}, CancellationToken.None);
			} finally {
				operation.stop();
			}
		};
		const progressShown = () => groupProgressBar.getContainer().classList.contains('active') && mainWindow.getComputedStyle(groupProgressBar.getContainer()).display !== 'none';
		const presentation = async () => {
			await timeout(250);
			return {
				noChangedFilesPlaceholder: shown('.multiDiffEditor .placeholder.visible'),
				emptyState: shown('.session-changes-editor-empty-state'),
				progress: progressShown(),
				ownProgress: !!parent.querySelector('.monaco-progress-container'),
			};
		};
		editor.setVisible(true);
		// Resolves the empty diffs once it stops waiting for the changes, which are still loading.
		await setInput(input);
		await waitForState(viewModel.isLoading, isLoading => !isLoading);
		const loading = await presentation();
		editor.setVisible(false);
		const loadingHidden = await presentation();
		editor.setVisible(true);
		const loadingShownAgain = await presentation();
		// Opening another input in the group makes it the active editor, which resets the group's progress, before this editor shows it.
		onDidGroupModelChange.fire({ kind: GroupModelChangeKind.EDITOR_ACTIVE });
		editor.clearInput();
		const settingOtherInput = setInput(otherInput);
		await timeout(50);
		const otherInputProgressRightAway = progressShown();
		await settingOtherInput;
		await waitForState(otherViewModel.isLoading, isLoading => !isLoading);
		const otherInputLoading = await presentation();
		changesetLoading.set(false, undefined);
		const loaded = await presentation();
		/** An input whose changes loaded, but whose diffs resolve only once let to. */
		const resolvingInput = (name: string) => {
			const resolvingViewModel = store.add(widget.createViewModel({ documents: ValueWithChangeEvent.const([]) }));
			const resolved = new DeferredPromise<void>();
			const resolving = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse(`session-changes:/x?${name}`)));
			resolving.getViewModel = async () => { await resolved.p; return resolvingViewModel; };
			resolving.clear = () => { };
			return { input: resolving, resolve: () => resolved.complete() };
		};
		const resolvingDiffs = resolvingInput('resolving');
		editor.clearInput();
		const settingResolvingDiffs = setInput(resolvingDiffs.input);
		await timeout(400);
		const diffsResolving = progressShown();
		const nextResolvingDiffs = resolvingInput('next');
		onDidGroupModelChange.fire({ kind: GroupModelChangeKind.EDITOR_ACTIVE });
		editor.clearInput();
		const settingNextResolvingDiffs = setInput(nextResolvingDiffs.input);
		await timeout(50);
		const nextDiffsResolvingRightAway = progressShown();
		resolvingDiffs.resolve();
		nextResolvingDiffs.resolve();
		await Promise.all([settingResolvingDiffs, settingNextResolvingDiffs]);
		editor.clearInput();

		assert.deepStrictEqual({ loading, loadingHidden, loadingShownAgain, otherInputProgressRightAway, otherInputLoading, loaded, diffsResolving, nextDiffsResolvingRightAway }, {
			loading: { noChangedFilesPlaceholder: false, emptyState: false, progress: true, ownProgress: false },
			loadingHidden: { noChangedFilesPlaceholder: false, emptyState: false, progress: false, ownProgress: false },
			loadingShownAgain: { noChangedFilesPlaceholder: false, emptyState: false, progress: true, ownProgress: false },
			otherInputProgressRightAway: true,
			otherInputLoading: { noChangedFilesPlaceholder: false, emptyState: false, progress: true, ownProgress: false },
			loaded: { noChangedFilesPlaceholder: false, emptyState: true, progress: false, ownProgress: false },
			diffsResolving: true,
			nextDiffsResolvingRightAway: true,
		});
	});

	test('waits and is pending for the changes of the chat its input names only, not for those of another chat of its session that the main window shows', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = activeSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		}());
		stubSessionHosts(instantiationService, store, { session: activeSession });
		const sessionResource = URI.parse('agent-host:/session');
		const chatLoading = observableValue('chatLoading', false);
		// The main window shows the session, with the changes of its chat there still loading.
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override readonly activeSessionHasGitRepositoryObs = constObservable(false);
			override readonly activeSessionResourceObs = constObservable<URI | undefined>(sessionResource);
			override readonly activeSessionChangesetLoadingObs = constObservable(true);
			override getSessionChanges(): IChangesSessionObservables {
				return upcastPartial<IChangesSessionObservables>({ changesObs: constObservable([]), changesetLoadingObs: chatLoading, hasGitRepositoryObs: constObservable(false) });
			}
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionsHostLayoutService, { agentWorkbenchLayout: AgentWorkbenchLayout.Desktop });
		const chat = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/session/x'), title: constObservable('x') });
		const session = upcastPartial<ISession>({ sessionId: 'session', resource: sessionResource, chats: constObservable([chat]) });
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(): ISession | undefined { return session; }
		}());
		instantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override readonly activeSessionUncommittedChangesCountObs = constObservable(0);
			override getChangesEditorFileCount() { return this.activeSessionUncommittedChangesCountObs; }
			override getSessionResource(): URI | undefined { return sessionResource; }
			override getChatResource(): URI | undefined { return chat.resource; }
		}());
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly viewMode = constObservable<DiffEditorViewMode>('automatic');
			override readonly diffEditorWordWrap = constObservable<SessionsWordWrap>('off');
		}());
		instantiationService.stub(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		instantiationService.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override show(): IProgressRunner { return emptyProgressRunner; }
		}());
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService(false));
		instantiationService.stub(ITextModelService, instantiationService.createInstance(InMemoryTextModelService));
		const editorInstantiationService = store.add(new InstantiationService(new ServiceCollection(), false, instantiationService));

		const parent = append(mainWindow.document.body, $('.editor-instance'));
		store.add(toDisposable(() => parent.remove()));
		const editor = store.add(editorInstantiationService.createInstance(SessionChangesEditor, new TestEditorGroupView(1)));
		editor.create(parent);
		editor.layout(new Dimension(800, 400));
		const widget = (editor as unknown as { widget: MultiDiffEditorWidget }).widget;
		const viewModel = store.add(widget.createViewModel({ documents: ValueWithChangeEvent.const([]) }));
		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('session-changes:/x')));
		input.getViewModel = async () => viewModel;
		input.clear = () => { };
		const state = () => ({ shown: widget.viewModel.get() === viewModel, pending: !!parent.querySelector('.session-changes-editor-body.changes-loading') });
		editor.setVisible(true);

		const opened = editor.setInput(input, undefined, {}, CancellationToken.None);
		// Well before the time setInput waits for changes that load.
		await timeout(50);
		const whileOtherChatLoads = state();
		chatLoading.set(true, undefined);
		const whileChatLoads = state();
		chatLoading.set(false, undefined);
		const chatLoaded = state();
		await opened;
		editor.clearInput();

		assert.deepStrictEqual({ whileOtherChatLoads, whileChatLoads, chatLoaded }, {
			whileOtherChatLoads: { shown: true, pending: false },
			whileChatLoads: { shown: true, pending: true },
			chatLoaded: { shown: true, pending: false },
		});
	});
});
