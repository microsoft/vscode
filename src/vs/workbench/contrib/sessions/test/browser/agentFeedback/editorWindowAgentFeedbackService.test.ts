/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { autorun, constObservable, IReader, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpression, IContextKeyChangeEvent, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IEditorService, IVisibleEditorsChangeEvent } from '../../../../../services/editor/common/editorService.js';
import { IVisibleEditorPane } from '../../../../../common/editor.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { extUriIgnorePathCase, isEqual } from '../../../../../../base/common/resources.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IFocusedSessionHostService } from '../../../../../services/sessions/browser/sessionHost.js';
import { IChat, ISession, ISessionFileChange, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent } from '../../../../chat/browser/chat.js';
import { IChatViewHostService, IChatViewHostShownSession } from '../../../../chat/browser/chatViewHost.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { IChatEditingService } from '../../../../chat/common/editing/chatEditingService.js';
import { LocalChatSessionUri } from '../../../../chat/common/model/chatUri.js';
import { IChatViewModel } from '../../../../chat/common/model/chatViewModel.js';
import { IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { EDITOR_WINDOW_AGENT_FEEDBACK_SETTING } from '../../../browser/agentFeedback/agentFeedbackEditorUtils.js';
import { EditorWindowAgentFeedbackService } from '../../../browser/agentFeedback/editorWindowAgentFeedbackService.js';
import { EditorWindowAgentFeedbackShownChat } from '../../../browser/agentFeedback/editorWindowAgentFeedbackShownChat.js';
import { IAgentsViewProvidersService } from '../../../browser/agentsView/agentsViewProviders.js';
import { EditorWindowShownChatService, IEditorWindowShownChatService } from '../../../browser/agentsView/editorWindowMainSessionHost.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { focusedSessionHostServiceOf, ITestShownChat } from '../sessionHostTestUtils.js';

suite('EditorWindowAgentFeedbackService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const sessionResource = URI.parse('test://session/1');
	const changedFile = URI.file('/repo/changed.ts');
	const changedOriginal = URI.from({ scheme: 'git', path: '/repo/changed.ts', query: 'HEAD' });
	const otherFile = URI.file('/repo/other.ts');

	let configurationService: TestConfigurationService;
	let shown: ISettableObservable<ITestShownChat | undefined>;
	let changes: ISettableObservable<readonly ISessionFileChange[]>;
	let session: ISession;
	let service: IAgentFeedbackService;
	let visibleEditorPanes: IVisibleEditorPane[];
	let onDidVisibleEditorsChange: Emitter<IVisibleEditorsChangeEvent>;
	let chatEnabled: boolean;
	let onDidChangeContext: Emitter<IContextKeyChangeEvent>;
	/** The name of a file that every name of it resolves to, as editors name it. */
	let canonicalOf: (uri: URI) => URI;

	function setEnabled(enabled: boolean): void {
		configurationService.setUserConfiguration(EDITOR_WINDOW_AGENT_FEEDBACK_SETTING, enabled);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === EDITOR_WINDOW_AGENT_FEEDBACK_SETTING }));
	}

	/** As AI features are enabled or disabled, which turns chat on or off. */
	function setChatEnabled(enabled: boolean): void {
		chatEnabled = enabled;
		onDidChangeContext.fire(upcastPartial<IContextKeyChangeEvent>({ affectsSome: keys => ChatContextKeys.enabled.keys().some(key => keys.has(key)) }));
	}

	function scopeOf(resource: URI): string | undefined {
		return service.getFeedbackSessionResource(resource)?.toString();
	}

	setup(() => {
		configurationService = new TestConfigurationService({ [EDITOR_WINDOW_AGENT_FEEDBACK_SETTING]: true });
		changes = observableValue<readonly ISessionFileChange[]>('changes', [{ modifiedUri: changedFile, originalUri: changedOriginal, insertions: 1, deletions: 0 }]);
		const chat = upcastPartial<IChat>({ changes });
		session = upcastPartial<ISession>({ resource: sessionResource, providerId: 'test', status: constObservable(SessionStatus.Completed), workspace: constObservable(undefined), mainChat: constObservable(chat) });
		shown = observableValue<ITestShownChat | undefined>('shown', { session, chat });
		visibleEditorPanes = [];
		onDidVisibleEditorsChange = store.add(new Emitter<IVisibleEditorsChangeEvent>());
		chatEnabled = true;
		onDidChangeContext = store.add(new Emitter<IContextKeyChangeEvent>());
		// As the file system of Windows compares files, the first name of a file is the one every name of it resolves to
		const canonicalUris = new Map<string, URI>();
		canonicalOf = uri => {
			const key = extUriIgnorePathCase.getComparisonKey(uri);
			const canonical = canonicalUris.get(key) ?? uri;
			canonicalUris.set(key, canonical);
			return canonical;
		};

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override onDidFilesChange = Event.None;
			override hasProvider(): boolean { return false; }
		});
		instantiationService.stub(IModelService, new class extends mock<IModelService>() {
			override getModel(): ITextModel | null { return null; }
		});
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IContextKeyService, new class extends mock<IContextKeyService>() {
			override onDidChangeContext = onDidChangeContext.event;
			override contextMatchesRules(rules: ContextKeyExpression | undefined) { return rules === ChatContextKeys.enabled ? chatEnabled : false; }
		});
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority: undefined }));
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri: extUriIgnorePathCase, asCanonicalUri: canonicalOf }));
		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() { });
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override onDidVisibleEditorsChange = onDidVisibleEditorsChange.event;
			override get visibleEditorPanes() { return visibleEditorPanes; }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidDeleteSession = Event.None;
			override onDidChangeSessions = Event.None;
			override getSession(resource: URI) { return resource.toString() === sessionResource.toString() ? session : undefined; }
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override onDidChangeProviders = Event.None;
		});
		instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({}));
		instantiationService.stub(IFocusedSessionHostService, focusedSessionHostServiceOf(shown));

		service = store.add(instantiationService.createInstance(EditorWindowAgentFeedbackService));
	});

	test('offers feedback on the files that the shown chat changed and the files with feedback, and none while no created session is shown', () => {
		const scopes = () => ({ changed: scopeOf(changedFile), original: scopeOf(changedOriginal), other: scopeOf(otherFile) });

		const changedByChat = scopes();
		service.addFeedback(sessionResource, changedFile, new Range(1, 1, 1, 1), 'feedback');
		// The agent reverts its change of the file: its feedback stays
		changes.set([], undefined);
		const withFeedbackOnly = scopes();
		shown.set(undefined, undefined);
		const noChat = scopes();

		const scope = sessionResource.toString();
		assert.deepStrictEqual({ changedByChat, withFeedbackOnly, noChat }, {
			changedByChat: { changed: scope, original: scope, other: undefined },
			withFeedbackOnly: { changed: scope, original: undefined, other: undefined },
			noChat: { changed: undefined, original: undefined, other: undefined },
		});
	});

	for (const { name, setOn } of [{ name: 'the setting', setOn: (on: boolean) => setEnabled(on) }, { name: 'AI features', setOn: (on: boolean) => setChatEnabled(on) }]) {
		test(`turning ${name} off drops the feedback and its scope; turning it on again starts without feedback`, () => {
			service.addFeedback(sessionResource, changedFile, new Range(1, 1, 1, 1), 'feedback');
			const events: string[] = [];
			store.add(service.onDidChangeFeedback(e => events.push(`feedback ${e.sessionResource.toString()}: ${e.feedbackItems.length}`)));
			store.add(service.onDidChangeFeedbackScope(() => events.push('scope')));

			setOn(false);
			const off = { scope: scopeOf(changedFile), feedback: service.getFeedback(sessionResource).length };
			setOn(true);
			const on = { scope: scopeOf(changedFile), feedback: service.getFeedback(sessionResource).length };

			assert.deepStrictEqual({ events, off, on }, {
				events: [`feedback ${sessionResource.toString()}: 0`, 'scope', 'scope'],
				off: { scope: undefined, feedback: 0 },
				on: { scope: sessionResource.toString(), feedback: 0 },
			});
		});
	}

	test('changes the scope as the shown chat changes other files, not as the changes of the same files update', () => {
		let scopeChanges = 0;
		store.add(service.onDidChangeFeedbackScope(() => scopeChanges++));

		changes.set([{ modifiedUri: changedFile, originalUri: changedOriginal, insertions: 5, deletions: 2 }], undefined);
		const sameFiles = scopeChanges;
		changes.set([{ modifiedUri: changedFile, originalUri: changedOriginal, insertions: 5, deletions: 2 }, { modifiedUri: otherFile, insertions: 1, deletions: 0 }], undefined);

		assert.deepStrictEqual({ sameFiles, otherFile: scopeChanges, otherScope: scopeOf(otherFile) }, { sameFiles: 0, otherFile: 1, otherScope: sessionResource.toString() });
	});

	test('follows the session the window shows, also for a file open while it showed a draft, and matches files as the file system does', () => {
		// The Chat view shows a draft while the file is open, then the chat that its first request became
		const draft = upcastPartial<ISession>({ resource: URI.parse('test://session/untitled'), status: constObservable(SessionStatus.Untitled), workspace: constObservable(undefined) });
		shown.set({ session: draft, chat: upcastPartial<IChat>({ changes: constObservable([]) }) }, undefined);
		const openFile = URI.file('/Users/me/repo/README.md');
		visibleEditorPanes = [upcastPartial<IVisibleEditorPane>({ input: upcastPartial<EditorInput>({ resource: openFile }) })];
		onDidVisibleEditorsChange.fire(upcastPartial<IVisibleEditorsChangeEvent>({}));
		const whileDraft = scopeOf(openFile);
		// The session names the window's folder in another case
		changes.set([{ modifiedUri: URI.file('/users/me/repo/readme.md'), insertions: 1, deletions: 0 }], undefined);
		shown.set({ session, chat: upcastPartial<IChat>({ changes }) }, undefined);

		assert.deepStrictEqual({ whileDraft, afterRequest: scopeOf(openFile) }, { whileDraft: undefined, afterRequest: sessionResource.toString() });
	});

	test('names the file of feedback as the window\'s editor of it does, also when the session names it in another case', () => {
		// The window opened the file before the agent commented on it in the case of its session
		const editorFile = URI.file('/Users/me/repo/README.md');
		const events: string[] = [];
		store.add(service.onDidChangeFeedback(e => events.push(...e.feedbackItems.map(item => item.resourceUri.path))));
		canonicalOf(editorFile);
		const added = service.addFeedback(sessionResource, URI.file('/users/me/repo/readme.md'), new Range(1, 1, 1, 1), 'by the agent');

		assert.deepStrictEqual({ added: added.resourceUri.path, read: service.getFeedback(sessionResource).map(item => item.resourceUri.path), events }, {
			added: '/Users/me/repo/README.md',
			read: ['/Users/me/repo/README.md'],
			events: ['/Users/me/repo/README.md'],
		});
	});

	test('changes the scope as a file the chat did not change gets its first feedback and as it loses its last', () => {
		const steps: string[] = [];
		store.add(service.onDidChangeFeedbackScope(() => steps.push(`scope: ${scopeOf(otherFile) ? 'in' : 'out'}`)));

		const first = service.addFeedback(sessionResource, otherFile, new Range(1, 1, 1, 1), 'first');
		const second = service.addFeedback(sessionResource, otherFile, new Range(2, 1, 2, 1), 'second');
		steps.push('second added');
		service.removeFeedback(sessionResource, first.id);
		steps.push('first removed');
		service.removeFeedback(sessionResource, second.id);

		assert.deepStrictEqual(steps, ['scope: in', 'second added', 'first removed', 'scope: out']);
	});
});

suite('EditorWindowAgentFeedbackShownChat', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const chatViewChat = URI.parse('agent-host-copilot:/chat-view');
	const chatEditorChat = URI.parse('agent-host-copilot:/chat-editor');
	const inlineChat = LocalChatSessionUri.forSession('inline');

	/** A chat widget, and the chat it shows. */
	interface ITestWidget {
		chat: URI;
		readonly widget: IChatWidget;
		readonly onDidChangeViewModel: Emitter<IChatWidgetViewModelChangeEvent>;
	}

	let instantiationService: TestInstantiationService;
	let shownChatService: EditorWindowShownChatService;
	let shownSession: ISettableObservable<IChatViewHostShownSession | undefined>;
	let onDidChangeFocusedSession: Emitter<void>;
	let onDidAddWidget: Emitter<IChatWidget>;
	let onDidRemoveWidget: Emitter<IChatWidget>;
	let widgets: ITestWidget[];
	let lastFocused: URI | undefined;
	/** The chats that their sessions have not loaded yet. */
	let unloadedChats: ISettableObservable<readonly URI[]>;
	let steps: string[];

	const chatOf = (resource: URI) => ({ session: upcastPartial<ISession>({ sessionId: resource.path }), chat: upcastPartial<IChat>({ resource }) });

	function addWidget(chat: URI): ITestWidget {
		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const testWidget: ITestWidget = { chat, widget: upcastPartial<IChatWidget>({ onDidChangeViewModel: onDidChangeViewModel.event }), onDidChangeViewModel };
		widgets.push(testWidget);
		onDidAddWidget.fire(testWidget.widget);
		return testWidget;
	}

	function removeWidget(testWidget: ITestWidget): void {
		widgets.splice(widgets.indexOf(testWidget), 1);
		onDidRemoveWidget.fire(testWidget.widget);
	}

	function showInWidget(testWidget: ITestWidget, chat: URI): void {
		const previousSessionResource = testWidget.chat;
		testWidget.chat = chat;
		testWidget.onDidChangeViewModel.fire({ previousSessionResource, currentSessionResource: chat });
	}

	function focus(chat: URI): void {
		lastFocused = chat;
		onDidChangeFocusedSession.fire();
	}

	function shown(step: string): void {
		steps.push(`${step}: ${shownChatService.shown.get()?.session.sessionId ?? 'none'}`);
	}

	setup(() => {
		shownSession = observableValue<IChatViewHostShownSession | undefined>('shownSession', { resource: LocalChatSessionUri.forSession('local'), reason: 'restore' });
		onDidChangeFocusedSession = store.add(new Emitter<void>());
		onDidAddWidget = store.add(new Emitter<IChatWidget>());
		onDidRemoveWidget = store.add(new Emitter<IChatWidget>());
		widgets = [];
		lastFocused = undefined;
		unloadedChats = observableValue<readonly URI[]>('unloadedChats', []);
		steps = [];
		shownChatService = new EditorWindowShownChatService();
		// As the window's session host does
		store.add(autorun(reader => shownChatService.shown.read(reader)));

		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentsViewProvidersService, upcastPartial<IAgentsViewProvidersService>({ acquire: () => { steps.push('acquire'); return toDisposable(() => steps.push('release')); } }));
		instantiationService.stub(IEditorWindowShownChatService, shownChatService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidChangeSession = Event.None;
			override getSessionForChatResource(resource: URI, reader?: IReader) {
				return LocalChatSessionUri.isLocalSession(resource) || unloadedChats.read(reader).some(chat => isEqual(chat, resource)) ? undefined : chatOf(resource);
			}
		});
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override onDidChangeFocusedSession = onDidChangeFocusedSession.event;
			override onDidAddWidget = onDidAddWidget.event;
			override onDidRemoveWidget = onDidRemoveWidget.event;
			override get lastFocusedWidget() { return lastFocused && upcastPartial<IChatWidget>({ viewModel: upcastPartial<IChatViewModel>({ sessionResource: lastFocused }) }); }
			override getAllWidgets() { return widgets.map(testWidget => testWidget.widget); }
			override getWidgetBySessionResource(resource: URI) { return widgets.find(testWidget => isEqual(testWidget.chat, resource))?.widget; }
		});
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({ shownSession }));
	});

	test('shows the chat of a session focused last, also while a chat of no session is focused, else the Chat view\'s, below the chats that features show; holds the providers only while a chat of a session can show', () => {
		const chatEditor = addWidget(chatEditorChat);
		addWidget(inlineChat);

		const shownChat = instantiationService.createInstance(EditorWindowAgentFeedbackShownChat);
		shown('local chat in the Chat view');
		shownSession.set({ resource: chatViewChat, reason: 'open' }, undefined);
		shown('chat of a session in the Chat view');
		focus(chatEditorChat);
		shown('chat editor focused');
		focus(inlineChat);
		shown('inline chat focused');
		removeWidget(chatEditor);
		shown('chat editor closed');
		const chatPart = shownChatService.bind(constObservable(chatOf(URI.parse('agent-host-copilot:/chat-part'))));
		shown('chat part shows a chat');
		chatPart.dispose();
		shownChat.dispose();
		shown('disposed');

		assert.deepStrictEqual(steps, [
			'local chat in the Chat view: none',
			'acquire',
			'chat of a session in the Chat view: /chat-view',
			'chat editor focused: /chat-editor',
			'inline chat focused: /chat-editor',
			'chat editor closed: /chat-view',
			'chat part shows a chat: /chat-part',
			'release',
			'disposed: none',
		]);
	});

	test('shows the Chat view\'s chat as the chat of a session focused last leaves its widget or its session, while a chat of no session is focused', () => {
		const otherEditorChat = URI.parse('agent-host-copilot:/other-editor');
		shownSession.set({ resource: chatViewChat, reason: 'open' }, undefined);
		const chatEditor = addWidget(chatEditorChat);
		addWidget(otherEditorChat);
		addWidget(inlineChat);

		store.add(instantiationService.createInstance(EditorWindowAgentFeedbackShownChat));
		focus(chatEditorChat);
		focus(inlineChat);
		shown('inline chat focused');
		showInWidget(chatEditor, LocalChatSessionUri.forSession('new'));
		shown('chat editor shows a new chat');
		focus(otherEditorChat);
		focus(inlineChat);
		shown('inline chat focused');
		// Such as when its session is deleted, while its editor stays open
		unloadedChats.set([otherEditorChat], undefined);
		shown('other chat editor\'s chat leaves its session');

		assert.deepStrictEqual(steps, [
			'acquire',
			'inline chat focused: /chat-editor',
			'chat editor shows a new chat: /chat-view',
			'inline chat focused: /other-editor',
			'other chat editor\'s chat leaves its session: /chat-view',
		]);
	});

	test('shows a restored chat as its session loads it, the Chat view\'s and the one focused last', () => {
		unloadedChats.set([chatViewChat, chatEditorChat], undefined);
		shownSession.set({ resource: chatViewChat, reason: 'restore' }, undefined);
		addWidget(chatEditorChat);

		store.add(instantiationService.createInstance(EditorWindowAgentFeedbackShownChat));
		shown('restored chat in the Chat view');
		unloadedChats.set([chatEditorChat], undefined);
		shown('its session loads it');
		focus(chatEditorChat);
		shown('restored chat editor focused');
		unloadedChats.set([], undefined);
		shown('its session loads it');

		assert.deepStrictEqual(steps, [
			'acquire',
			'restored chat in the Chat view: none',
			'its session loads it: /chat-view',
			'restored chat editor focused: /chat-view',
			'its session loads it: /chat-editor',
		]);
	});
});
