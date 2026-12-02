/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { TestContextService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IChat, ISession } from '../../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IChatViewContribution, IChatViewHostService, IChatViewNewChatTarget } from '../../../../chat/browser/chatViewHost.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../../../chat/common/constants.js';
import { ChatViewSessionComposer, ChatViewSessionComposerContribution, ChatViewSessionComposerState } from '../../../browser/chatView/chatViewSessionComposer.contribution.js';
import { EditorWindowNewSessionPicks } from '../../../browser/agentsView/editorWindowNewSessionPicks.js';
import { ChatEditorContent, IChatEditorComposer } from '../../../browser/chatEditor/chatEditorContent.js';
import { ChatWindowComposerModel, ChatWindowComposers, IChatWindowComposerInit, RestoredChatWindowComposer } from '../../../browser/chatEditor/chatWindowComposer.js';
import { IEditorWindowComposerFolderOptions, IEditorWindowComposerFoldersService } from '../../../browser/editorWindow/editorWindowComposerFolders.js';
import { INewSessionDraftHost } from '../../../browser/parts/chatView.js';

suite('ChatViewSessionComposerContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the Chat view composes new sessions with the chat area\'s composer only in Agents mode, while it shows chats itself and AI features are available', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const onDidChangeMode = store.add(new Emitter<boolean>());
		const onDidChangeContext = store.add(new Emitter<IContextKeyChangeEvent>());
		let agentsMode = false;
		let available = true;
		const configuration = new TestConfigurationService({ [ChatConfiguration.ChatViewSessionsOpenChatIn]: ChatViewSessionsOpenChatIn.ChatPanel });
		const registered: IChatViewContribution[] = [];
		const state = upcastPartial<ChatViewSessionComposerState>({ dispose: () => { } });
		instantiationService.stubInstance(ChatViewSessionComposerState, state);
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }));
		instantiationService.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ get isActive() { return agentsMode; }, onDidChange: onDidChangeMode.event }));
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IContextKeyService, upcastPartial<IContextKeyService>({ onDidChangeContext: onDidChangeContext.event, contextMatchesRules: () => available }));
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({
			register: contribution => {
				registered.push(contribution);
				return toDisposable(() => registered.splice(registered.indexOf(contribution), 1));
			},
		}));
		store.add(instantiationService.createInstance(ChatViewSessionComposerContribution));
		const provides = () => registered.some(contribution => contribution.newChatComposer?.ctor === ChatViewSessionComposer && contribution.newChatComposer.staticArguments[0] === state);
		const setOpenChatIn = async (value: ChatViewSessionsOpenChatIn) => {
			await configuration.setUserConfiguration(ChatConfiguration.ChatViewSessionsOpenChatIn, value);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: key => key === ChatConfiguration.ChatViewSessionsOpenChatIn, affectedKeys: new Set([ChatConfiguration.ChatViewSessionsOpenChatIn]), change: { keys: [], overrides: [] }, source: ConfigurationTarget.USER });
		};

		const editorMode = provides();
		agentsMode = true;
		onDidChangeMode.fire(true);
		const chatPanel = provides();
		await setOpenChatIn(ChatViewSessionsOpenChatIn.ChatArea);
		const chatArea = provides();
		await setOpenChatIn(ChatViewSessionsOpenChatIn.ChatPanel);
		available = false;
		onDidChangeContext.fire({ affectsSome: () => true, allKeysContainedIn: () => true });
		const aiUnavailable = provides();

		assert.deepStrictEqual({ editorMode, chatPanel, chatArea, aiUnavailable }, { editorMode: false, chatPanel: true, chatArea: false, aiUnavailable: false });
	});

	test('the Chat view\'s composer is created with the chat area\'s folders, so that it locks its workspace, offers Chat beside it and leaves New Worktree to the agent\'s isolation picker as the chat area\'s does', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const folderOptions: IEditorWindowComposerFolderOptions = {
			allowedFolders: constObservable([URI.file('/own')]),
			allowedWorkspace: constObservable(URI.file('/own.code-workspace')),
			offersNewWorktree: constObservable(false),
			offersQuickChat: constObservable(true),
		};
		const shown: INewSessionDraftHost[] = [];
		instantiationService.stubInstance(ChatEditorContent, upcastPartial<ChatEditorContent>({ element: document.createElement('div'), setComposer: (content: IChatEditorComposer | undefined) => { if (content) { shown.push(content.draftHost); } }, dispose: () => { } }));
		instantiationService.stub(IStorageService, store.add(new TestStorageService()));
		instantiationService.stub(IEditorWindowComposerFoldersService, upcastPartial<IEditorWindowComposerFoldersService>({ getComposerFolderOptions: () => folderOptions, registerComposer: () => toDisposable(() => { }) }));
		let created: IChatWindowComposerInit | undefined;
		const model = store.add(new class extends Disposable {
			readonly session = constObservable(undefined);
			readonly onDidPickTarget = Event.None;
			readonly onDidStart = Event.None;
		}());
		const composers = upcastPartial<ChatWindowComposers>({
			restore: async () => undefined,
			create: (_resource: URI, init: IChatWindowComposerInit) => { created = init; return upcastPartial<ChatWindowComposerModel>(model); },
		});
		const state = upcastPartial<ChatViewSessionComposerState>({ composers, picks: upcastPartial<EditorWindowNewSessionPicks>({ store: () => { } }), remember: () => { } });
		const composer = store.add(instantiationService.createInstance(ChatViewSessionComposer, state, document.createElement('div'), { folder: URI.file('/own') }));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			allowedFolders: created?.allowedFolders?.get().map(folder => folder.path),
			allowedWorkspace: created?.allowedWorkspace?.get()?.path,
			offersNewWorktree: created?.offersNewWorktree?.get(),
			offersQuickChat: created?.offersQuickChat?.get(),
			shown: shown.length === 1 && composer.model === shown[0],
		}, { allowedFolders: ['/own'], allowedWorkspace: '/own.code-workspace', offersNewWorktree: false, offersQuickChat: true, shown: true });
	});
	/**
	 * The shared state of the Chat view's composers, as the window opens with a composer stored whose send started
	 * `session`; `restore` resolves its restoration.
	 */
	function createRestoringState(restore: () => Promise<RestoredChatWindowComposer | undefined>) {
		const instantiationService = store.add(new TestInstantiationService());
		const storage = store.add(new TestStorageService());
		const stored = URI.parse('chat-window-composer:/stored');
		storage.store('sessions.chatView.composer', stored.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const events: string[] = [];
		const model = store.add(new class extends Disposable {
			readonly session = constObservable(undefined);
			readonly onDidPickTarget = Event.None;
			readonly onDidStart = Event.None;
		}());
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		instantiationService.stubInstance(ChatWindowComposers, upcastPartial<ChatWindowComposers>({
			didFinishRestore: claimed => events.push(`claim ${claimed.map(resource => resource.path).join()}`),
			restore: async resource => { events.push(`restore ${resource.path}`); return restore(); },
			didOpen: chats => events.push(`forget ${chats.map(chat => chat.path).join()}`),
			create: (_resource: URI, init: IChatWindowComposerInit) => { events.push(`create${init.target?.folderUri ? ` at ${init.target.folderUri.path}` : ''}`); return upcastPartial<ChatWindowComposerModel>(model); },
			dispose: () => { },
		}));
		instantiationService.stubInstance(ChatEditorContent, upcastPartial<ChatEditorContent>({ element: document.createElement('div'), setComposer: () => { }, dispose: () => { } }));
		instantiationService.stub(IEditorWindowComposerFoldersService, upcastPartial<IEditorWindowComposerFoldersService>({ getComposerFolderOptions: () => ({}), registerComposer: () => toDisposable(() => { }), toAllowedFolder: uri => uri }));
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({ activeEditor: undefined }));
		const state = store.add(instantiationService.createInstance(ChatViewSessionComposerState));
		const createComposer = (target?: IChatViewNewChatTarget) => {
			const composer = store.add(instantiationService.createInstance(ChatViewSessionComposer, state, document.createElement('div'), target));
			store.add(composer.onDidStart(chat => events.push(`start ${chat.path}`)));
			return composer;
		};
		return { events, createComposer };
	}

	const restoredSession = (chat: string) => ({ kind: 'session' as const, session: upcastPartial<ISession>({ mainChat: constObservable(upcastPartial<IChat>({ resource: URI.parse(chat) })) }) });

	test('a composer stored with a send that started its session shows that session once: it is forgotten once it shows, and the next New Chat composes afresh', async () => {
		const { events, createComposer } = createRestoringState(async () => restoredSession('agent-chat:/started'));
		const first = createComposer();
		await timeout(0);
		first.didShowStartedChat(URI.parse('agent-chat:/started'));
		first.dispose();
		createComposer();
		await timeout(0);

		assert.deepStrictEqual(events, ['claim /stored', 'restore /stored', 'start /started', 'forget /started', 'create at /testWorkspace']);
	});

	test('a composer aimed somewhere while it restores aims there: the new chat the user asked for wins over the session its stored send started', async () => {
		const restored = new DeferredPromise<RestoredChatWindowComposer | undefined>();
		const { events, createComposer } = createRestoringState(() => restored.p);
		const composer = createComposer();
		composer.aim({ folder: URI.file('/other') });
		restored.complete(restoredSession('agent-chat:/started'));
		await timeout(0);

		assert.deepStrictEqual(events, ['claim /stored', 'restore /stored', 'forget /started', 'create at /other']);
	});
});
