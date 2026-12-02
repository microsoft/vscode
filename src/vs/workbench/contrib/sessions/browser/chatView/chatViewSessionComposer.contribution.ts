/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableFromEvent } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IChatViewHostService, IChatViewNewChatComposer, IChatViewNewChatTarget } from '../../../chat/browser/chatViewHost.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../../chat/common/constants.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { AgentsViewAvailable } from '../agentsView/agentsChatPartContext.js';
import { AgentsChatViewHost } from '../agentsView/agentsChatViewHost.js';
import { applyRememberedNewSessionPicks, EditorWindowNewSessionPicks } from '../agentsView/editorWindowNewSessionPicks.js';
import { ChatEditorContent } from '../chatEditor/chatEditorContent.js';
import { ChatWindowComposerModel, ChatWindowComposers, createChatWindowComposerResource } from '../chatEditor/chatWindowComposer.js';
import { waitForSessionChat } from '../chatEditor/sessionChatEditorHost.js';
import { IEditorWindowComposerFoldersService } from '../editorWindow/editorWindowComposerFolders.js';
import { getEditorWindowComposerTarget } from '../editorWindow/editorWindowSessionsPresenter.js';
import { INewSessionTarget } from '../parts/chatView.js';

/** Where the Chat view stores its new-session composer, apart from the composers of the chat area and the chat windows. */
export const CHAT_VIEW_COMPOSERS_STORAGE_KEY = 'sessions.chatView.composers';
/** The resource of the Chat view's composer, whose stored composer it restores. */
const CHAT_VIEW_COMPOSER_RESOURCE_STORAGE_KEY = 'sessions.chatView.composer';

/** How long a restored composer waits for the session its send started to be known. */
const RESTORE_SESSION_TIMEOUT = 30_000;

/**
 * What the Chat view's new-session composers share while the Chat view composes new sessions with them: the composers they
 * store apart from the chat area's, what the user picked last, and the composer stored as the window last closed, which the
 * first composer without a target restores, once.
 */
export class ChatViewSessionComposerState extends Disposable {

	readonly composers: ChatWindowComposers;
	readonly picks: EditorWindowNewSessionPicks;
	/** The resource of the composer stored as the window last closed, until a composer takes it to restore it. */
	private _stored: URI | undefined;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IStorageService private readonly _storageService: IStorageService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
	) {
		super();
		this.composers = this._register(instantiationService.createInstance(ChatWindowComposers, async (resource: URI) => (await waitForSessionChat(sessionsManagementService, resource, RESTORE_SESSION_TIMEOUT))?.session, CHAT_VIEW_COMPOSERS_STORAGE_KEY));
		this.picks = new EditorWindowNewSessionPicks(_storageService);
		const stored = _storageService.get(CHAT_VIEW_COMPOSER_RESOURCE_STORAGE_KEY, StorageScope.WORKSPACE);
		this._stored = stored ? URI.parse(stored) : undefined;
		this.composers.didFinishRestore(this._stored ? [this._stored] : []);
	}

	/** Takes the composer stored as the window last closed to restore it, once: later composers start afresh. */
	takeStored(): URI | undefined {
		const stored = this._stored;
		this._stored = undefined;
		return stored;
	}

	/** Remembers `resource` as the composer that the Chat view shows, to restore as the window opens next. */
	remember(resource: URI): void {
		this._storageService.store(CHAT_VIEW_COMPOSER_RESOURCE_STORAGE_KEY, resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** Forgets the stored composer that restored as `chat`, which shows now, so that it does not restore again. */
	didShow(chat: URI): void {
		this.composers.didOpen([chat]);
	}
}

/**
 * The new-session composer of the Chat view, as the chat area shows it: the same composer, created with the folders of the
 * editor window's composers, so that it locks its workspace and offers New Worktree as theirs do. It shows in place of the
 * Chat view's chat, which shows the chat of the session it starts.
 */
export class ChatViewSessionComposer extends Disposable implements IChatViewNewChatComposer {

	private readonly _content: ChatEditorContent;
	private readonly _composer = this._register(new MutableDisposable<DisposableStore>());
	private _model: ChatWindowComposerModel | undefined;
	/** What it was aimed at last while it restored or created its composer, which it aims that composer at. */
	private _pendingTarget: IChatViewNewChatTarget | undefined;

	private readonly _onDidStart = this._register(new Emitter<URI>());
	readonly onDidStart: Event<URI> = this._onDidStart.event;

	constructor(
		private readonly _state: ChatViewSessionComposerState,
		container: HTMLElement,
		target: IChatViewNewChatTarget | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IEditorWindowComposerFoldersService private readonly _composerFolders: IEditorWindowComposerFoldersService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IEditorService private readonly _editorService: IEditorService,
		@IChatViewHostService private readonly _chatViewHostService: IChatViewHostService,
	) {
		super();
		this._content = this._register(instantiationService.createInstance(ChatEditorContent, { showHeader: false }));
		this._content.element.classList.add('chat-view-session-composer');
		container.appendChild(this._content.element);
		this._pendingTarget = target;
		this._restoreOrCreate(target ? undefined : _state.takeStored()).catch(onUnexpectedError);
	}

	/** The composer it shows, once it restored or created it. */
	get model(): ChatWindowComposerModel | undefined {
		return this._model;
	}

	/**
	 * Restores the composer stored as the window closed, `stored`, with what was typed in it, or else creates one. Where it
	 * is aimed meanwhile wins over what it restores: the user asked for a new chat there.
	 */
	private async _restoreOrCreate(stored: URI | undefined): Promise<void> {
		const restored = stored && await this._state.composers.restore(stored, session => this._openStartedSession(session), this._composerFolders.getComposerFolderOptions());
		if (this._store.isDisposed) {
			if (restored?.kind === 'composer') {
				restored.composer.dispose();
			}
			return;
		}
		const target = this._pendingTarget;
		this._pendingTarget = undefined;
		if (restored?.kind === 'session' && !target) {
			// Its send had started its session: the Chat view shows that session
			this._onDidStart.fire(restored.session.mainChat.get().resource);
			return;
		}
		if (restored?.kind === 'session') {
			// Its session shows in the sessions list; it does not restore again
			this._state.didShow(restored.session.mainChat.get().resource);
		}
		if (restored?.kind === 'composer' && stored) {
			this._show(restored.composer);
			this._state.didShow(stored);
			if (target) {
				this.aim(target);
			}
			return;
		}
		const resource = createChatWindowComposerResource();
		this._state.remember(resource);
		this._show(this._state.composers.create(resource, { target: this._getTarget(target), ...this._composerFolders.getComposerFolderOptions() }, session => this._openStartedSession(session)));
	}

	/** `target` as the chat area aims its composers, or, without one, the window's folder with what the user picked last. */
	private _getTarget(target: IChatViewNewChatTarget | undefined): INewSessionTarget | undefined {
		const aimed = target && AgentsChatViewHost.toComposerTarget(target);
		if (aimed) {
			return aimed;
		}
		return applyRememberedNewSessionPicks(getEditorWindowComposerTarget(this._workspaceContextService, this._editorService), this._state.picks.read(), {
			toAllowedFolder: uri => this._composerFolders.toAllowedFolder(uri),
			isAgentAvailable: (providerId, sessionTypeId) => this._sessionsManagementService.getAllProviderSessionTypes().some(offered => offered.providerId === providerId && (!sessionTypeId || offered.sessionType.id === sessionTypeId)),
		});
	}

	private _show(model: ChatWindowComposerModel): void {
		const store = new DisposableStore();
		store.add(model);
		// It follows the window's folder with the window's other composers, and what the user picks is what they start with next
		store.add(this._composerFolders.registerComposer(model));
		store.add(model.onDidPickTarget(picked => this._state.picks.store(picked)));
		store.add(model.onDidStart(session => this._onDidStart.fire(session.mainChat.get().resource)));
		this._model = model;
		this._composer.value = store;
		this._content.setComposer({ draftHost: model, session: model.session });
	}

	/** Shows a session that the composer started in the background, such as from its status, in the Chat view. */
	private async _openStartedSession(session: ISession): Promise<void> {
		await this._chatViewHostService.openSession(session.mainChat.get().resource);
	}

	aim(target: IChatViewNewChatTarget): void {
		if (!this._model) {
			this._pendingTarget = target;
			return;
		}
		const aimed = AgentsChatViewHost.toComposerTarget(target);
		if (aimed) {
			this._model.requestTarget(aimed);
		}
	}

	didShowStartedChat(chat: URI): void {
		this._state.didShow(chat);
	}

	layout(width: number, height: number): void {
		this._content.layout(width, height, 0, 0);
	}

	focus(): void {
		this._content.focus();
	}

	setVisible(visible: boolean): void {
		this._content.setVisible(visible);
	}
}

/**
 * While an editor window is in Agents mode and its Chat view shows the chats of sessions itself (Show Chat In: Chat Panel), the
 * Chat view composes new sessions with the composer of the chat area, in place of its own chat input, so that both start
 * sessions alike. Outside Agents mode, and with AI features off, the Chat view keeps its own chat input.
 */
export class ChatViewSessionComposerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatViewSessionComposer';

	constructor(
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IChatViewHostService chatViewHostService: IChatViewHostService,
	) {
		super();
		if (environmentService.isSessionsWindow) {
			return;
		}
		const agentsMode = observableFromEvent(this, agentsModeService.onDidChange, () => agentsModeService.isActive);
		const openChatIn = observableConfigValue<string>(ChatConfiguration.ChatViewSessionsOpenChatIn, ChatViewSessionsOpenChatIn.ChatPanel, configurationService);
		const available = ContextKeyExpr.and(ChatContextKeys.enabled, AgentsViewAvailable)!;
		const availableKeys = new Set(available.keys());
		const chatAvailable = observableFromEvent(this, Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(availableKeys)), () => contextKeyService.contextMatchesRules(available));
		const enabled = derived(this, reader => agentsMode.read(reader) && openChatIn.read(reader) === ChatViewSessionsOpenChatIn.ChatPanel && chatAvailable.read(reader));
		this._register(autorun(reader => {
			if (enabled.read(reader)) {
				const state = reader.store.add(instantiationService.createInstance(ChatViewSessionComposerState));
				reader.store.add(chatViewHostService.register({ newChatComposer: new SyncDescriptor(ChatViewSessionComposer, [state]) }));
			}
		}));
	}
}

registerWorkbenchContribution2(ChatViewSessionComposerContribution.ID, ChatViewSessionComposerContribution, WorkbenchPhase.AfterRestored);
