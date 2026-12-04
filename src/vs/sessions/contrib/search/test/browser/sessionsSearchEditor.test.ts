/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, Dimension, getActiveElement } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { SearchCompletionReason, SearchLifecycleStatus, SearchResultKind, SearchState, SearchTargetKind } from '../../../../../platform/agentHost/common/state/protocol/channels-search/state.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { IChatWidget, IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { IChatRequestViewModel, IChatViewModel } from '../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { INotebookEditorService } from '../../../../../workbench/contrib/notebook/browser/services/notebookEditorService.js';
import { IReplaceService } from '../../../../../workbench/contrib/search/browser/replace.js';
import { INotebookSearchService } from '../../../../../workbench/contrib/search/common/notebookSearch.js';
import { SearchEditorScheme } from '../../../../../workbench/contrib/searchEditor/browser/constants.js';
import { getOrMakeSearchEditorInput } from '../../../../../workbench/contrib/searchEditor/browser/searchEditorInput.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatEntitlementService, IChatSentiment } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ChatInteractivity, IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { SessionsSearchEditor } from '../../browser/sessionsSearchEditor.js';
import { InSessionsChatSearch } from '../../browser/chatSearchWidget.js';

suite('Sessions Search editor scopes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const backend = URI.parse('ahp-chat://host/opaque/member');
	const chat = upcastPartial<IChat>({ resource: URI.parse('remote-test:/catalog#peer'), interactivity: constObservable(ChatInteractivity.Full) });
	const main = upcastPartial<IChat>({ resource: URI.parse('remote-test:/catalog'), interactivity: constObservable(ChatInteractivity.Full) });
	const hidden = upcastPartial<IChat>({ resource: URI.parse('remote-test:/catalog#worker'), interactivity: constObservable(ChatInteractivity.Hidden) });

	async function createPane(additionalChats = 0, legacyPaging = false) {
		const configuration = new TestConfigurationService({ search: { searchOnType: false, searchEditor: { defaultNumberOfContextLines: 0 } } });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const services = workbenchInstantiationService({ configurationService: () => configuration }, store);
		const context = store.add(new ContextKeyService(configuration));
		services.stub(IContextKeyService, context);
		services.stub(IAccessibleViewService, { getOpenAriaHint: () => null });
		services.stub(IUserInteractionService, new MockUserInteractionService());
		services.stub(INotebookSearchService, {});
		services.stub(INotebookEditorService, { onDidAddNotebookEditor: Event.None });
		services.stub(IReplaceService, {});
		services.stub(IEditorProgressService, {});
		const sentiment = observableValue<IChatSentiment>('sentiment', {});
		services.stub(IChatEntitlementService, { sentimentObs: sentiment });
		const providers = store.add(services.createInstance(SessionsProvidersService));
		services.stub(ISessionsProvidersService, providers);
		const requested: string[][] = [];
		const old = new DeferredPromise<void>();
		const subscribed = new DeferredPromise<void>();
		let oldToken = CancellationToken.None;
		const connection = upcastPartial<IAgentConnection>({
			openChatMessageSearch: async (chats, query, token) => {
				requested.push(chats.map(uri => uri.toString()));
				if (query.text === 'old') {
					oldToken = token;
					await subscribed.complete();
					await old.p;
				}
				if (query.text === 'failure') {
					throw new Error('test transport error');
				}
				const state: SearchState = {
					query: { ...query, targets: [{ kind: SearchTargetKind.ChatMessages, chats: chats.map(uri => uri.toString()) }] },
					lifecycle: { status: SearchLifecycleStatus.Completed, reason: SearchCompletionReason.LimitReached },
					results: [backend.toString(), 'ahp-chat://host/not-advertised'].map(resource => ({
						kind: SearchResultKind.ChatMessage, resource, turnId: 'earlier-turn', title: 'Peer chat',
						match: { text: `✨ ${query.text} in a reply`, highlights: [{ rangeStart: 2, rangeEnd: 2 + query.text.length }] },
					})),
				};
				return {
					object: upcastPartial<IAgentSubscription<SearchState>>({ value: state, verifiedValue: state, onDidChange: Event.None, onDidError: Event.None }),
					dispose() { },
				};
			},
		});
		const peers = Array.from({ length: additionalChats }, (_, index) => upcastPartial<IChat>({ resource: main.resource.with({ fragment: `peer-${index}` }), interactivity: chat.interactivity }));
		const advertised = new Map(peers.map(peer => [peer.resource.toString(), backend.with({ path: `/member/${peer.resource.fragment}` })]));
		advertised.set(chat.resource.toString(), backend);
		advertised.set(hidden.resource.toString(), backend.with({ path: '/worker' }));
		const provider = upcastPartial<IAgentHostSessionsProvider>({
			id: 'agenthost-test', label: 'Test host', getAgentConnection: () => connection,
			getBackendChatResource: resource => advertised.get(resource.toString()),
		});
		store.add(providers.registerProvider(provider));
		store.add(providers.registerProvider(upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-offline', label: 'Offline', getAgentConnection: () => undefined })));
		store.add(providers.registerProvider(upcastPartial<IAgentHostSessionsProvider>({ id: 'agenthost-old', label: 'Older host', getAgentConnection: () => upcastPartial<IAgentConnection>({}) })));
		const session = upcastPartial<ISession>({ sessionId: 'test/catalog', resource: main.resource, providerId: provider.id, chats: constObservable([main, hidden, ...peers, chat]) });
		services.stub(ISessionsManagementService, { getSessions: () => [session] });

		const opened: string[] = [];
		const focused = new DeferredPromise<void>();
		const deferred = observableValue<ReadonlySet<string>>('deferred', new Set(legacyPaging ? [] : ['earlier-turn']));
		const cursor = observableValue<string | undefined>('page', legacyPaging ? 'older' : undefined);
		let ids = legacyPaging ? ['other'] : ['earlier-turn', 'other'];
		services.stub(ISessionsService, { openChat: async (owner, resource) => { opened.push(owner.sessionId, resource.toString()); } });
		const widget = upcastPartial<IChatWidget>({
			visible: true,
			viewModel: upcastPartial<IChatViewModel>({
				sessionResource: chat.resource,
				model: upcastPartial<IChatModel>({
					olderHistoryCursor: cursor, deferredResponseIds: deferred,
					loadOlderHistory: async () => { opened.push('load page'); ids = ['earlier-turn', 'other']; cursor.set('even-older', undefined); },
					loadDeferredResponse: async id => { opened.push(`load ${id}`); deferred.set(new Set(), undefined); },
				}),
				getItems: () => ids.map(id => upcastPartial<IChatRequestViewModel>({ id, message: { text: '', parts: [] } })),
			}),
			reveal: item => opened.push(`reveal ${item.id}`),
			focus: item => { opened.push(`focus ${item.id}`); void focused.complete(); },
		});
		const inactiveWidget = upcastPartial<IChatWidget>({ visible: false, viewModel: widget.viewModel });
		services.stub(IChatWidgetService, { getAllWidgets: () => [inactiveWidget, widget] });
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
		store.add(toDisposable(() => root.remove()));
		const pane = store.add(services.createInstance(SessionsSearchEditor, new TestEditorGroupView(1)));
		pane.create(root);
		const input = store.add(services.invokeFunction(getOrMakeSearchEditorInput, {
			from: 'rawData', resultsContents: 'existing file result', config: { query: 'file query', filesToInclude: 'src' },
			modelUri: URI.from({ scheme: SearchEditorScheme, fragment: 'chat-scope-test' }),
		}));
		await pane.setInput(input, { preserveFocus: true }, { newInGroup: true }, CancellationToken.None);
		pane.layout(new Dimension(520, 360));
		const select = (name: string) => {
			const radio = [...root.querySelectorAll<HTMLElement>('[role=radio]')].find(item => item.textContent === name);
			assert.ok(radio);
			radio.click();
		};
		const type = (query: string) => {
			const field = root.querySelector<HTMLInputElement>('.chat-search-query input');
			assert.ok(field);
			field.value = query;
			field.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			return field;
		};
		return { root, pane, input, context, sentiment, select, type, requested, opened, focused, old, subscribed, oldCancelled: () => oldToken.isCancellationRequested };
	}

	test('searches only advertised chats, renders snippet-relative highlights and opens the exact peer turn', async () => {
		const { root, pane, select, type, requested, opened, focused } = await createPane();
		select('Chats');
		type('needle');
		await pane.runSearch();
		const rows = root.querySelectorAll<HTMLElement>('.chat-search-results .monaco-list-row');
		assert.deepStrictEqual([...rows].map(row => [row.textContent, row.querySelector('.highlight')?.textContent]), [['Peer chat — Test host✨ needle in a reply', 'needle']]);
		const summary = root.querySelector('[role=status]')?.textContent;
		assert.ok(summary?.includes('Matches shown: 1. More may exist.') && summary.includes('Not connected: Offline') && summary.includes('not supported by: Older host'));
		rows[0].click();
		await focused.p;
		assert.deepStrictEqual({ requested, opened }, { requested: [[backend.toString()]], opened: ['test/catalog', chat.resource.toString(), 'load earlier-turn', 'reveal earlier-turn', 'focus earlier-turn'] });
	});

	test('searches a catalog larger than a single host request and stops paging at the selected turn', async () => {
		const { root, pane, context, select, type, requested, opened, focused } = await createPane(140, true);
		select('Chats');
		const field = type('needle');
		field.focus();
		await pane.runSearch();
		field.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
		const list = root.querySelector<HTMLElement>('.chat-search-results .monaco-list');
		assert.ok(list && getActiveElement() === list && context.getContext(list).getValue(InSessionsChatSearch.key));
		list.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.strictEqual(getActiveElement(), field);
		root.querySelector<HTMLElement>('.chat-search-results .monaco-list-row')!.click();
		await focused.p;
		assert.deepStrictEqual({
			allTargets: new Set(requested.flat()).size, requestsWithinHostLimit: requested.every(batch => batch.length <= 128), opened,
		}, { allTargets: 141, requestsWithinHostLimit: true, opened: ['test/catalog', chat.resource.toString(), 'load page', 'reveal earlier-turn', 'focus earlier-turn'] });
	});

	test('discards a late query, reports failures and restores Files unchanged when AI is hidden', async () => {
		const { root, pane, input, sentiment, select, type, old, subscribed, oldCancelled } = await createPane();
		const fileInput = root.querySelector<HTMLTextAreaElement>('.query-container textarea');
		const fileResults = pane.getControl().getModel();
		assert.ok(fileInput && fileResults && !root.querySelector('.sessions-chat-search'));
		select('Chats');
		type('old');
		const pending = pane.runSearch();
		await subscribed.p;
		type('new');
		await pane.runSearch();
		await old.complete();
		await pending;
		pane.clearInput();
		await pane.setInput(input, { preserveFocus: true }, { newInGroup: false }, CancellationToken.None);
		assert.deepStrictEqual([oldCancelled(), root.querySelector('.chat-search-match .highlight')?.textContent], [true, 'new']);
		const field = type('failure');
		await pane.runSearch();
		assert.ok(root.querySelector('.chat-search-summary')?.textContent?.includes('Search did not finish on: Test host'));
		field.focus();
		sentiment.set({ hidden: true }, undefined);
		assert.deepStrictEqual({
			scopeHidden: root.querySelector<HTMLElement>('.sessions-search-scope')?.hidden,
			chats: !!root.querySelector('.sessions-chat-search'), fileQuery: fileInput.value,
			fileResults: fileResults.getValue(), focused: getActiveElement() === fileInput,
		}, { scopeHidden: true, chats: false, fileQuery: 'file query', fileResults: 'existing file result', focused: true });
	});
});
