/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { autorun, constObservable, derived, derivedDisposable, derivedOpts, IObservable, IReader, observableFromEvent, observableSignalFromEvent, runOnChange } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { IFeedbackPullRequest } from '../../../../../platform/agentHost/common/meta/agentFeedbackAnnotations.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IFocusedSessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ISession, ISessionFileChange, isSessionCreated } from '../../../../services/sessions/common/session.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAcceptFeedbackOptions, IAgentFeedbackAddedEvent, IAgentFeedbackChangeEvent, IAgentFeedbackCommentRevealEvent, IAgentFeedbackContext, IAgentFeedbackConvertedEvent, IAgentFeedbackNavigationBearing, IAgentFeedbackNavigationChangeEvent, IAgentFeedbackReplyAddedEvent, IAgentFeedbackService, IAgentFeedbackSubmittedEvent, INavigableSessionComment, ISubmitFeedbackOptions } from '../agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../agentFeedbackModel.js';
import { ICodeReviewSuggestion } from '../codeReviewService.js';
import { EDITOR_WINDOW_AGENT_FEEDBACK_SETTING, getChangeResources } from './agentFeedbackEditorUtils.js';
import { AgentFeedbackService } from './agentFeedbackService.js';

/** A created session that an editor window shows, and the files that take feedback in it. */
interface IShownSessionScope {
	readonly session: ISession;
	/** The files that the chat the window shows of the session changed, and the files with feedback in the session. */
	readonly files: ResourceSet;
}

/**
 * The agent feedback of an editor window while its setting is on: the feedback service, and the session that the window
 * shows with the files that take feedback in it.
 */
class EnabledAgentFeedback extends Disposable {

	readonly service: AgentFeedbackService;
	/** By the files: not as the changes of a file update. Keeps the chat's changes loading while observed. */
	readonly shown: IObservable<IShownSessionScope | undefined>;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
	) {
		super();
		this.service = this._register(instantiationService.createInstance(AgentFeedbackService));
		const feedbackChanged = observableSignalFromEvent(this, this.service.onDidChangeFeedback);
		this.shown = derivedOpts<IShownSessionScope | undefined>({ owner: this, equalsFn: (a, b) => a === b || (!!a && !!b && a.session === b.session && a.files.size === b.files.size && [...a.files].every(resource => b.files.has(resource))) }, reader => {
			const host = focusedSessionHostService.focusedHost.read(reader);
			const session = host.session.read(reader);
			if (!session || !isSessionCreated(session, reader)) {
				return undefined;
			}
			feedbackChanged.read(reader);
			// As the file system compares them: a session can name the window's folder in another case on Windows
			const files = new ResourceSet((host.chat.read(reader)?.changes.read(reader) ?? []).flatMap(getChangeResources), uri => uriIdentityService.extUri.getComparisonKey(uri));
			for (const item of this.service.getFeedback(session.resource)) {
				files.add(item.resourceUri);
			}
			return { session, files };
		});
	}
}

/**
 * Whether an editor window offers agent feedback: while {@link EDITOR_WINDOW_AGENT_FEEDBACK_SETTING} is on and AI features
 * are enabled, and not in a remote window, which shows no sessions.
 */
export function observeEditorWindowAgentFeedbackEnabled(owner: object, configurationService: IConfigurationService, contextKeyService: IContextKeyService, environmentService: IWorkbenchEnvironmentService): IObservable<boolean> {
	if (environmentService.remoteAuthority) {
		return constObservable(false);
	}
	const setting = observableConfigValue(EDITOR_WINDOW_AGENT_FEEDBACK_SETTING, false, configurationService);
	const chatEnabledKeys = new Set(ChatContextKeys.enabled.keys());
	const chatEnabled = observableFromEvent(owner, Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(chatEnabledKeys)), () => contextKeyService.contextMatchesRules(ChatContextKeys.enabled));
	return derived(owner, reader => setting.read(reader) && chatEnabled.read(reader));
}

/**
 * The agent feedback of an editor window. While it is on (see {@link observeEditorWindowAgentFeedbackEnabled}), it is the
 * feedback of an {@link AgentFeedbackService}, on the files that the chat the window shows changed and the files that
 * already have feedback: an editor window shows any file, not only the files of a session as the Agents window does. It
 * offers no feedback for a new session, whose composer in an editor window does not send it. While it is off, it has no
 * feedback and creates none of the sessions services that feedback reads; turning it off drops the feedback the window kept.
 */
export class EditorWindowAgentFeedbackService extends Disposable implements IAgentFeedbackService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeFeedback = this._register(new Emitter<IAgentFeedbackChangeEvent>());
	readonly onDidChangeFeedback = this._onDidChangeFeedback.event;
	private readonly _onDidChangeFeedbackVisibility = this._register(new Emitter<URI>());
	readonly onDidChangeFeedbackVisibility = this._onDidChangeFeedbackVisibility.event;
	private readonly _onDidChangeNavigation = this._register(new Emitter<IAgentFeedbackNavigationChangeEvent>());
	readonly onDidChangeNavigation = this._onDidChangeNavigation.event;
	private readonly _onDidRevealSessionComment = this._register(new Emitter<IAgentFeedbackCommentRevealEvent>());
	readonly onDidRevealSessionComment = this._onDidRevealSessionComment.event;
	private readonly _onDidChangeFeedbackScope = this._register(new Emitter<void>());
	readonly onDidChangeFeedbackScope = this._onDidChangeFeedbackScope.event;
	private readonly _onDidAddFeedback = this._register(new Emitter<IAgentFeedbackAddedEvent>());
	readonly onDidAddFeedback = this._onDidAddFeedback.event;
	private readonly _onDidConvertFeedback = this._register(new Emitter<IAgentFeedbackConvertedEvent>());
	readonly onDidConvertFeedback = this._onDidConvertFeedback.event;
	private readonly _onDidAddReply = this._register(new Emitter<IAgentFeedbackReplyAddedEvent>());
	readonly onDidAddReply = this._onDidAddReply.event;
	private readonly _onDidSubmitFeedback = this._register(new Emitter<IAgentFeedbackSubmittedEvent>());
	readonly onDidSubmitFeedback = this._onDidSubmitFeedback.event;

	readonly activeFeedbackSessionResource: IObservable<URI>;

	/** The feedback while the setting is on. */
	private readonly _enabled: IObservable<EnabledAgentFeedback | undefined>;
	/** The feedback service while the setting is on. */
	private readonly _service: IObservable<IAgentFeedbackService | undefined>;
	/** The sessions that have feedback, whose feedback goes with the service when the setting turns off. */
	private readonly _sessionsWithFeedback = new ResourceSet();
	/** The feedback items as the window's editors name their files, by the items of the service: the same object while an item is unchanged. */
	private readonly _canonicalItems = new WeakMap<IAgentFeedback, IAgentFeedback>();

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
	) {
		super();

		const enabled = observeEditorWindowAgentFeedbackEnabled(this, configurationService, contextKeyService, environmentService);
		this._enabled = derivedDisposable(this, reader => enabled.read(reader) ? instantiationService.createInstance(EnabledAgentFeedback) : undefined);
		this._service = derived(this, reader => this._enabled.read(reader)?.service);
		this.activeFeedbackSessionResource = derived(this, reader => this._service.read(reader)?.activeFeedbackSessionResource.read(reader) ?? AGENT_FEEDBACK_NEW_SESSION_RESOURCE);

		// Also keeps the service while the setting is on
		this._register(autorun(reader => {
			const feedback = this._enabled.read(reader);
			if (!feedback) {
				return;
			}
			const service = feedback.service;
			reader.store.add(service.onDidChangeFeedback(e => {
				if (e.feedbackItems.length) {
					this._sessionsWithFeedback.add(e.sessionResource);
				} else {
					this._sessionsWithFeedback.delete(e.sessionResource);
				}
				this._onDidChangeFeedback.fire({ sessionResource: e.sessionResource, feedbackItems: e.feedbackItems.map(item => this._canonicalItem(item)) });
			}));
			// Files come into scope as the window shows another session, as its chat changes files and as a file gets its
			// first feedback, and leave it as a file loses its last
			reader.store.add(runOnChange(feedback.shown, () => this._onDidChangeFeedbackScope.fire()));
			reader.store.add(service.onDidChangeFeedbackVisibility(e => this._onDidChangeFeedbackVisibility.fire(e)));
			reader.store.add(service.onDidChangeNavigation(e => this._onDidChangeNavigation.fire(e)));
			reader.store.add(service.onDidRevealSessionComment(e => this._onDidRevealSessionComment.fire(e)));
			reader.store.add(service.onDidChangeFeedbackScope(() => this._onDidChangeFeedbackScope.fire()));
			reader.store.add(service.onDidAddFeedback(e => this._onDidAddFeedback.fire(e)));
			reader.store.add(service.onDidConvertFeedback(e => this._onDidConvertFeedback.fire(e)));
			reader.store.add(service.onDidAddReply(e => this._onDidAddReply.fire(e)));
			reader.store.add(service.onDidSubmitFeedback(e => this._onDidSubmitFeedback.fire(e)));
		}));
		this._register(runOnChange(this._service, () => {
			const sessionsWithFeedback = [...this._sessionsWithFeedback];
			this._sessionsWithFeedback.clear();
			for (const sessionResource of sessionsWithFeedback) {
				this._onDidChangeFeedback.fire({ sessionResource, feedbackItems: [] });
			}
			this._onDidChangeFeedbackScope.fire();
		}));
	}

	/**
	 * The session the window shows, when its chat changed the file or the file has feedback in it. A file belongs to the
	 * session the window shows now, not to the one shown when the file opened: a chat in the Chat view replaces its draft
	 * as its first request sends, with the files open.
	 */
	getSessionForFile(resourceUri: URI, hostSession?: ISession): ISession | undefined {
		const feedback = this._enabled.get();
		const shown = feedback?.shown.get();
		const session = hostSession ?? shown?.session;
		if (!feedback || !session || !isSessionCreated(session)) {
			return undefined;
		}
		// The scope catches up with a feedback change after consumers hear of it, so the feedback is also read as it is now
		const inScope = session === shown?.session && shown.files.has(resourceUri);
		return inScope || feedback.service.getFeedback(session.resource).some(item => this._uriIdentityService.extUri.isEqual(item.resourceUri, resourceUri)) ? session : undefined;
	}

	getFeedbackSessionResource(resourceUri: URI, hostSession?: ISession): URI | undefined {
		return this.getSessionForFile(resourceUri, hostSession)?.resource;
	}

	/**
	 * The feedback item with its file as the window's editors name it, which they compare it with: a session can name a
	 * file in another case than the window on Windows, such as one the agent or the Agents window added feedback on.
	 */
	private _canonicalItem(item: IAgentFeedback): IAgentFeedback {
		let canonical = this._canonicalItems.get(item);
		if (!canonical) {
			const resourceUri = this._uriIdentityService.asCanonicalUri(item.resourceUri);
			canonical = resourceUri.toString() === item.resourceUri.toString() ? item : { ...item, resourceUri };
			this._canonicalItems.set(item, canonical);
		}
		return canonical;
	}

	addFeedback(sessionResource: URI, resourceUri: URI, range: IRange, text: string, suggestion?: ICodeReviewSuggestion, context?: IAgentFeedbackContext, sourcePRReviewCommentId?: string, kind?: AgentFeedbackKind, state?: AgentFeedbackState, sourcePullRequest?: IFeedbackPullRequest, sourcePRReviewCommentAuthor?: string): IAgentFeedback {
		const service = this._service.get();
		if (!service) {
			throw new Error('Agent feedback is not available in this window');
		}
		return this._canonicalItem(service.addFeedback(sessionResource, resourceUri, range, text, suggestion, context, sourcePRReviewCommentId, kind, state, sourcePullRequest, sourcePRReviewCommentAuthor));
	}

	async addFeedbackAndSubmit(sessionResource: URI, resourceUri: URI, range: IRange, text: string, suggestion?: ICodeReviewSuggestion, context?: IAgentFeedbackContext, sourcePRReviewCommentId?: string, kind?: AgentFeedbackKind): Promise<void> {
		await this._service.get()?.addFeedbackAndSubmit(sessionResource, resourceUri, range, text, suggestion, context, sourcePRReviewCommentId, kind);
	}

	acceptFeedback(sessionResource: URI, feedbackId: string, options?: IAcceptFeedbackOptions): void {
		this._service.get()?.acceptFeedback(sessionResource, feedbackId, options);
	}

	removeFeedback(sessionResource: URI, feedbackId: string): void {
		this._service.get()?.removeFeedback(sessionResource, feedbackId);
	}

	updateFeedback(sessionResource: URI, feedbackId: string, newText: string): void {
		this._service.get()?.updateFeedback(sessionResource, feedbackId, newText);
	}

	updateFeedbackSourcePullRequest(sessionResource: URI, feedbackId: string, sourcePullRequest: IFeedbackPullRequest, sourcePRReviewCommentAuthor?: string): void {
		this._service.get()?.updateFeedbackSourcePullRequest(sessionResource, feedbackId, sourcePullRequest, sourcePRReviewCommentAuthor);
	}

	setFeedbackResolved(sessionResource: URI, feedbackId: string, resolved: boolean): void {
		this._service.get()?.setFeedbackResolved(sessionResource, feedbackId, resolved);
	}

	addReply(sessionResource: URI, feedbackId: string, replyText: string): void {
		this._service.get()?.addReply(sessionResource, feedbackId, replyText);
	}

	getFeedback(sessionResource: URI): readonly IAgentFeedback[] {
		return this._service.get()?.getFeedback(sessionResource).map(item => this._canonicalItem(item)) ?? [];
	}

	isAgentHostSession(sessionResource: URI): boolean {
		return this._service.get()?.isAgentHostSession(sessionResource) ?? false;
	}

	showFeedbackInEditor(sessionResource: URI, feedbackIds: readonly string[]): void {
		this._service.get()?.showFeedbackInEditor(sessionResource, feedbackIds);
	}

	hideFeedbackInEditor(sessionResource: URI, feedbackId: string): void {
		this._service.get()?.hideFeedbackInEditor(sessionResource, feedbackId);
	}

	getVisibleResolvedFeedbackIds(sessionResource: URI): ReadonlySet<string> {
		return this._service.get()?.getVisibleResolvedFeedbackIds(sessionResource) ?? new Set();
	}

	hasLoadedFeedback(sessionResource: URI): boolean {
		return this._service.get()?.hasLoadedFeedback(sessionResource) ?? true;
	}

	getChatChanges(sessionResource: URI, reader?: IReader): readonly ISessionFileChange[] {
		return this._service.read(reader)?.getChatChanges(sessionResource, reader) ?? [];
	}

	isFeedbackFileDeleted(resourceUri: URI, changes: readonly ISessionFileChange[], reader?: IReader): boolean {
		return this._service.read(reader)?.isFeedbackFileDeleted(resourceUri, changes, reader) ?? false;
	}

	registerFeedbackResourceScope(resourceUri: URI, sessionResource: URI): IDisposable {
		return this._service.get()?.registerFeedbackResourceScope(resourceUri, sessionResource) ?? Disposable.None;
	}

	getMostRecentSessionForResource(resourceUri: URI): URI | undefined {
		return this._service.get()?.getMostRecentSessionForResource(resourceUri);
	}

	async revealFeedback(sessionResource: URI, feedbackId: string): Promise<void> {
		await this._service.get()?.revealFeedback(sessionResource, feedbackId);
	}

	async revealSessionComment(sessionResource: URI, commentId: string, resourceUri: URI, range: IRange, codeSelection?: string): Promise<void> {
		await this._service.get()?.revealSessionComment(sessionResource, commentId, resourceUri, range, codeSelection);
	}

	getNextFeedback(sessionResource: URI, next: boolean): IAgentFeedback | undefined {
		const item = this._service.get()?.getNextFeedback(sessionResource, next);
		return item && this._canonicalItem(item);
	}

	getNextNavigableItem<T extends INavigableSessionComment>(sessionResource: URI, items: readonly T[], next: boolean): T | undefined {
		return this._service.get()?.getNextNavigableItem(sessionResource, items, next);
	}

	setNavigationAnchor(sessionResource: URI, itemId: string | undefined, options?: { readonly reveal?: boolean }): void {
		this._service.get()?.setNavigationAnchor(sessionResource, itemId, options);
	}

	getNavigationBearing(sessionResource: URI, items?: readonly INavigableSessionComment[]): IAgentFeedbackNavigationBearing {
		return this._service.get()?.getNavigationBearing(sessionResource, items) ?? { activeIdx: -1, totalCount: 0 };
	}

	clearFeedback(sessionResource: URI): void {
		this._service.get()?.clearFeedback(sessionResource);
	}

	markFeedbackSubmitted(sessionResource: URI, feedbackIds?: readonly string[]): void {
		this._service.get()?.markFeedbackSubmitted(sessionResource, feedbackIds);
	}

	async submitFeedback(sessionResource: URI, options?: ISubmitFeedbackOptions): Promise<boolean> {
		return await this._service.get()?.submitFeedback(sessionResource, options) ?? false;
	}
}
