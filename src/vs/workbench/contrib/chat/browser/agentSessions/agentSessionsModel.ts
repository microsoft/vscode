/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ThrottledDelayer } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../base/common/map.js';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { safeStringify } from '../../../../../base/common/objects.js';
import { derived, IObservable, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { SESSION_META_EHCLI_ADOPTABLE_KEY } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { ILogService, LogLevel } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { Extensions, IOutputChannelRegistry, IOutputService } from '../../../../services/output/common/output.js';
import { ChatSessionRefreshReason, ChatSessionStatus as AgentSessionStatus, IChatSessionItem, IChatSessionsService, isSessionInProgressStatus, ResolvedChatSessionsExtensionPoint } from '../../common/chatSessionsService.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { IChatWidgetService } from '../chat.js';
import { dedupeMigratedCopilotCliSessions, legacyCopilotCliResource } from '../copilotCliEventsUri.js';
import { AgentSessionProviders, getAgentSessionProvider, getAgentSessionProviderIcon, getAgentSessionProviderName, isAgentHostTarget, isBuiltInAgentSessionProvider } from './agentSessions.js';
import { IChatSessionFileChange, IChatSessionFileChange2 } from '../../../../common/chatSessionFileChange.js';

//#region Interfaces, Types

export { ChatSessionStatus as AgentSessionStatus, isSessionInProgressStatus } from '../../common/chatSessionsService.js';

export type AgentSessionRefreshReason = Exclude<ChatSessionRefreshReason, 'initial'>;

/** Keeps refresh intent and errors in the same batch across the delayer and throttler queues. */
interface IProviderResolution {
	refreshReason: AgentSessionRefreshReason | undefined;
	resolveItems: boolean;
	readonly errors: unknown[];
}

export interface IAgentSessionsModel {

	readonly onWillResolve: Event<string /* provider */>;
	readonly onDidResolve: Event<string /* provider */>;

	readonly onDidChangeSessions: Event<void>;
	readonly onDidChangeSessionArchivedState: Event<IAgentSession>;

	readonly resolved: boolean;

	readonly sessions: IAgentSession[];
	readonly sessionsIncludingAutomationRuns?: IAgentSession[];
	getSession(resource: URI): IAgentSession | undefined;

	/**
	 * Returns an observable that emits the latest {@link IAgentSession} for the
	 * given resource (or `undefined` if no session is currently known).
	 *
	 * The observable updates whenever the underlying session collection changes.
	 * The first call for a given resource lazily triggers
	 * {@link IChatSessionsService.resolveChatSessionItem} so consumers reading
	 * lazy properties (e.g. `changes`) see fresh values once the provider has
	 * resolved them. In-flight resolves are deduplicated by the chat sessions
	 * service.
	 */
	observeSession(resource: URI): IObservable<IAgentSession | undefined>;

	/** Resolves sessions; automatic refreshes may reuse fresh data. Errors are logged and isolated, with an optional observer. */
	resolve(provider: string | string[] | undefined, onError?: (error: unknown) => void, reason?: AgentSessionRefreshReason): Promise<void>;
}

interface IAgentSessionData extends Omit<IChatSessionItem, 'archived' | 'children' | 'iconPath' | 'isRead'> {

	readonly providerType: string;
	readonly providerLabel: string;

	readonly resource: URI;

	readonly status: AgentSessionStatus;
	readonly statusKnown?: boolean;

	readonly tooltip?: string | IMarkdownString;

	readonly label: string;
	readonly description?: string | IMarkdownString;
	readonly badge?: string | IMarkdownString;
	readonly icon: ThemeIcon;

	readonly timing: IChatSessionItem['timing'];

	readonly changes?: IChatSessionItem['changes'];
	readonly children?: readonly IAgentSession[];
	readonly parentSession?: {
		readonly resource: URI;
		readonly label: string;
	};
}

/**
 * Checks if the provided changes object represents valid diff information.
 */
export function hasValidDiff(changes: IAgentSession['changes']): boolean {
	if (!changes) {
		return false;
	}

	if (changes instanceof Array) {
		return changes.length > 0;
	}

	return changes.files > 0 || changes.insertions > 0 || changes.deletions > 0;
}

/**
 * Gets a summary of agent session changes, converting from array format to object format if needed.
 */
export function getAgentChangesSummary(changes: IAgentSession['changes']) {
	if (!changes) {
		return;
	}

	if (!(changes instanceof Array)) {
		return changes;
	}

	let insertions = 0;
	let deletions = 0;
	for (const change of changes) {
		insertions += change.insertions;
		deletions += change.deletions;
	}

	return { files: changes.length, insertions, deletions };
}

export interface IAgentSession extends IAgentSessionData {
	isArchived(): boolean;
	setArchived(archived: boolean): void;

	isPinned(): boolean;
	setPinned(pinned: boolean): Promise<void> | void;

	isRead(): boolean;
	isMarkedUnread(): boolean;
	setRead(read: boolean): void;
}

interface IInternalAgentSessionData extends Omit<IAgentSessionData, 'children'> {

	readonly children?: readonly IInternalAgentSessionData[];

	/**
	 * The `archived` property is provided by the session provider
	 * and will be used as the initial value if the user has not
	 * changed the archived state for the session previously. It
	 * is kept internal to not expose it publicly. Use `isArchived()`
	 * and `setArchived()` methods instead.
	 */
	readonly archived: boolean | undefined;

	/**
	 * Read state as reported by the session's provider, authoritative for
	 * providers that own it (see {@link ownsReadState}). Kept internal — use
	 * `isRead()` / `setRead()`.
	 */
	readonly providerIsRead: boolean | undefined;
}

interface IInternalAgentSession extends Omit<IAgentSession, 'children'>, Omit<IInternalAgentSessionData, 'children'> {
	readonly children?: readonly IInternalAgentSession[];
}

export function isLocalAgentSessionItem(session: IAgentSession): boolean {
	return session.providerType === AgentSessionProviders.Local;
}

/**
 * Resolves the pull request associated with an agent session from its provider metadata,
 * preferring an explicit `pullRequestUrl` and falling back to `pullRequestNumber` combined
 * with `owner`/`name`. Returns `undefined` when the session has no associated pull request.
 */
export function getAgentSessionPullRequestUri(session: Pick<IAgentSession, 'metadata'>): URI | undefined {
	const metadata = session.metadata;
	if (!metadata) {
		return undefined;
	}

	const url = metadata.pullRequestUrl;
	if (typeof url === 'string' && url) {
		try {
			return URI.parse(url);
		} catch {
			// Fall through to the number based lookup below.
		}
	}

	const prNumber = metadata.pullRequestNumber;
	const owner = metadata.owner;
	const name = metadata.name;
	if (typeof prNumber === 'number' && typeof owner === 'string' && owner && typeof name === 'string' && name) {
		return URI.parse(`https://github.com/${owner}/${name}/pull/${prNumber}`);
	}

	return undefined;
}

/**
 * The value for the `chatSessionPullRequest` context key for a session. Never returns an
 * "unknown" value: callers here always have the session's metadata in hand.
 */
export function getAgentSessionPullRequestContextValue(session: Pick<IAgentSession, 'metadata'>): 'available' | 'none' {
	return getAgentSessionPullRequestUri(session) ? 'available' : 'none';
}

export function isAgentHostAgentSessionItem(session: IAgentSession): boolean {
	return isAgentHostTarget(session.providerType);
}

export function isAgentSession(obj: unknown): obj is IAgentSession {
	const session = obj as IAgentSession | undefined;

	return URI.isUri(session?.resource)
		&& typeof session.isArchived === 'function'
		&& typeof session.setArchived === 'function'
		&& typeof session.isPinned === 'function'
		&& typeof session.setPinned === 'function'
		&& typeof session.isRead === 'function'
		&& typeof session.isMarkedUnread === 'function'
		&& typeof session.setRead === 'function';
}

export function isAgentSessionChild(session: IAgentSession): session is IAgentSession & { readonly parentSession: NonNullable<IAgentSession['parentSession']> } {
	return session.parentSession !== undefined;
}

export function isAgentSessionsModel(obj: unknown): obj is IAgentSessionsModel {
	const sessionsModel = obj as IAgentSessionsModel | undefined;

	return Array.isArray(sessionsModel?.sessions) && typeof sessionsModel?.getSession === 'function';
}

interface IAgentSessionState {
	readonly archived?: boolean;
	readonly pinned?: boolean;
	readonly read?: number /* last date turned read */;
}

export const enum AgentSessionSection {

	// Pinned Grouping
	Pinned = 'pinned',

	// Date Grouping
	Today = 'today',
	Yesterday = 'yesterday',
	Week = 'week',
	Older = 'older',
	Archived = 'archived',

	// Capped Grouping
	More = 'more',

	// Repository Grouping
	Repository = 'repository',
}

export interface IAgentSessionSection {
	readonly section: AgentSessionSection;
	readonly label: string;
	readonly sessions: IAgentSession[];
}

export function isAgentSessionSection(obj: unknown): obj is IAgentSessionSection {
	const candidate = obj as IAgentSessionSection;

	return typeof candidate.section === 'string' && Array.isArray(candidate.sessions);
}

/**
 * A "Show N More..." item that appears as the last child
 * of a capped repository group section.
 */
export interface IAgentSessionShowMore {
	readonly showMore: true;
	readonly sectionLabel: string;
	readonly remainingCount: number;
}

export function isAgentSessionShowMore(obj: unknown): obj is IAgentSessionShowMore {
	return (obj as IAgentSessionShowMore)?.showMore === true;
}

/**
 * A "Show less" item that appears as the last child
 * of an expanded repository group section to allow collapsing back.
 */
export interface IAgentSessionShowLess {
	readonly showLess: true;
	readonly sectionLabel: string;
}

export function isAgentSessionShowLess(obj: unknown): obj is IAgentSessionShowLess {
	return (obj as IAgentSessionShowLess)?.showLess === true;
}

export interface IMarshalledAgentSessionContext {
	readonly $mid: MarshalledId.AgentSessionContext;

	readonly session: IAgentSession;
	readonly sessions: IAgentSession[]; // support for multi-selection
	readonly showAutomationRuns?: boolean;
}

export function isMarshalledAgentSessionContext(thing: unknown): thing is IMarshalledAgentSessionContext {
	if (typeof thing === 'object' && thing !== null) {
		const candidate = thing as IMarshalledAgentSessionContext;
		return candidate.$mid === MarshalledId.AgentSessionContext && typeof candidate.session === 'object' && candidate.session !== null;
	}

	return false;
}

/**
 * Adapts the argument of the shared sessions list menu, an array of selected sessions
 * that only share a `resource` with agent sessions, to the marshalled context the agent
 * session actions expect. Any other context is returned unchanged. Returns `undefined`
 * when none of the selected sessions is a known agent session.
 */
export function toAgentSessionContext(context: IAgentSession | IMarshalledAgentSessionContext | readonly { readonly resource: URI }[] | undefined, getSession: (resource: URI) => IAgentSession | undefined): IAgentSession | IMarshalledAgentSessionContext | undefined {
	if (!Array.isArray(context)) {
		return context as IAgentSession | IMarshalledAgentSessionContext | undefined;
	}

	const sessions: IAgentSession[] = [];
	for (const candidate of context as readonly { readonly resource: URI }[]) {
		const session = URI.isUri(candidate?.resource) ? getSession(candidate.resource) : undefined;
		if (session) {
			sessions.push(session);
		}
	}

	return sessions.length > 0 ? { $mid: MarshalledId.AgentSessionContext, session: sessions[0], sessions } : undefined;
}

//#endregion

//#region Sessions Logger

const agentSessionsOutputChannelId = 'agentSessionsOutput';
const agentSessionsOutputChannelLabel = localize('agentSessionsOutput', "Agent Sessions");

function statusToString(status: AgentSessionStatus): string {
	switch (status) {
		case AgentSessionStatus.Failed: return 'Failed';
		case AgentSessionStatus.Completed: return 'Completed';
		case AgentSessionStatus.InProgress: return 'InProgress';
		case AgentSessionStatus.NeedsInput: return 'NeedsInput';
		default: return `Unknown(${status})`;
	}
}

class AgentSessionsLogger extends Disposable {

	private isChannelRegistered = false;

	constructor(
		private readonly getSessionsData: () => {
			sessions: Iterable<IInternalAgentSession>;
			sessionStates: ResourceMap<IAgentSessionState>;
		},
		@ILogService private readonly logService: ILogService,
		@IOutputService private readonly outputService: IOutputService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService
	) {
		super();

		this.updateChannelRegistration();
		this.registerListeners();
	}

	private updateChannelRegistration(): void {
		const chatDisabled = this.chatEntitlementService.sentiment.hidden;

		if (chatDisabled && this.isChannelRegistered) {
			Registry.as<IOutputChannelRegistry>(Extensions.OutputChannels).removeChannel(agentSessionsOutputChannelId);
			this.isChannelRegistered = false;
		} else if (!chatDisabled && !this.isChannelRegistered) {
			Registry.as<IOutputChannelRegistry>(Extensions.OutputChannels).registerChannel({
				id: agentSessionsOutputChannelId,
				label: agentSessionsOutputChannelLabel,
				log: false
			});
			this.isChannelRegistered = true;
		}
	}

	private registerListeners(): void {
		this._register(this.logService.onDidChangeLogLevel(level => {
			if (level === LogLevel.Trace) {
				this.logAllStatsIfTrace('Log level changed to trace');
			}
		}));

		this._register(this.chatEntitlementService.onDidChangeSentiment(() => {
			this.updateChannelRegistration();
		}));
	}

	logIfTrace(msg: string): void {
		if (this.logService.getLevel() !== LogLevel.Trace) {
			return;
		}

		this.trace(`[Agent Sessions] ${msg}`);
	}

	logAllStatsIfTrace(reason: string): void {
		if (this.logService.getLevel() !== LogLevel.Trace) {
			return;
		}

		this.logAllSessions(reason);
		this.logSessionStates();
	}

	private logAllSessions(reason: string): void {
		const { sessions, sessionStates } = this.getSessionsData();

		const lines: string[] = [];
		lines.push(`=== Agent Sessions (${reason}) ===`);

		let count = 0;
		for (const session of sessions) {
			count++;
			const state = sessionStates.get(session.resource);

			lines.push(`--- Session: ${session.label} ---`);
			lines.push(`  Resource: ${session.resource.toString()}`);
			lines.push(`  Provider Type: ${session.providerType}`);
			lines.push(`  Provider Label: ${session.providerLabel}`);
			lines.push(`  Status: ${statusToString(session.status)}`);
			lines.push(`  Icon: ${session.icon.id}`);

			if (session.description) {
				lines.push(`  Description: ${typeof session.description === 'string' ? session.description : session.description.value}`);
			}
			if (session.badge) {
				lines.push(`  Badge: ${typeof session.badge === 'string' ? session.badge : session.badge.value}`);
			}
			if (session.tooltip) {
				lines.push(`  Tooltip: ${typeof session.tooltip === 'string' ? session.tooltip : session.tooltip.value}`);
			}

			// Timing info
			lines.push(`  Timing:`);
			lines.push(`    Created: ${session.timing.created ? new Date(session.timing.created).toISOString() : 'N/A'}`);
			lines.push(`    Last Request Started: ${session.timing.lastRequestStarted ? new Date(session.timing.lastRequestStarted).toISOString() : 'N/A'}`);
			lines.push(`    Last Request Ended: ${session.timing.lastRequestEnded ? new Date(session.timing.lastRequestEnded).toISOString() : 'N/A'}`);

			// Changes info
			if (session.changes) {
				const summary = getAgentChangesSummary(session.changes);
				if (summary) {
					lines.push(`  Changes: ${summary.files} files, +${summary.insertions} -${summary.deletions}`);
				}
			}

			// Metadata
			if (session.metadata && Object.keys(session.metadata).length > 0) {
				lines.push(`  Metadata:`);
				for (const [key, value] of Object.entries(session.metadata)) {
					const renderedValue = typeof value === 'string' ? value : safeStringify(value);
					lines.push(`    ${key}: ${renderedValue}`);
				}
			}

			// Our state (read/unread, archived)
			lines.push(`  State:`);
			lines.push(`    Archived (provider): ${session.archived ?? 'N/A'}`);
			lines.push(`    Archived (computed): ${session.isArchived()}`);
			lines.push(`    Archived (stored): ${state?.archived ?? 'N/A'}`);
			lines.push(`    Pinned: ${session.isPinned()}`);
			lines.push(`    Pinned (stored): ${state?.pinned ?? 'N/A'}`);
			lines.push(`    Read: ${session.isRead()}`);
			lines.push(`    Read date (stored): ${state?.read ? new Date(state.read).toISOString() : 'N/A'}`);

			lines.push('');
		}

		lines.unshift(`Total sessions: ${count}`, '');

		lines.push(`=== End Agent Sessions ===`);

		this.trace(lines.join('\n'));
	}

	private logSessionStates(): void {
		const { sessionStates } = this.getSessionsData();

		const lines: string[] = [];
		lines.push(`=== Session States ===`);
		lines.push(`Total stored states: ${sessionStates.size}`);
		lines.push('');

		for (const [resource, state] of sessionStates) {
			lines.push(`URI: ${resource.toString()}`);
			lines.push(`  Archived: ${state.archived}`);
			lines.push(`  Pinned: ${state.pinned}`);
			lines.push(`  Read: ${state.read ? new Date(state.read).toISOString() : '0 (unread)'}`);
			lines.push('');
		}

		lines.push(`=== End Session States ===`);

		this.trace(lines.join('\n'));
	}

	private trace(msg: string): void {
		const channel = this.outputService.getChannel(agentSessionsOutputChannelId);
		if (!channel) {
			return;
		}

		channel.append(`${msg}\n`);
	}
}

//#endregion

export class AgentSessionsModel extends Disposable implements IAgentSessionsModel {

	private readonly _onWillResolve = this._register(new Emitter<string>());
	readonly onWillResolve = this._onWillResolve.event;

	private readonly _onDidResolve = this._register(new Emitter<string>());
	readonly onDidResolve = this._onDidResolve.event;

	private readonly _onDidChangeSessions = this._register(new Emitter<void>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private readonly _onDidChangeSessionArchivedState = this._register(new Emitter<IAgentSession>());
	readonly onDidChangeSessionArchivedState = this._onDidChangeSessionArchivedState.event;

	private _resolved = false;
	get resolved(): boolean { return this._resolved; }

	private _sessions: ResourceMap<IInternalAgentSession>;
	get sessions(): IAgentSession[] {
		return this.sessionsIncludingAutomationRuns.filter(session => session.metadata?.isAutomation !== true);
	}

	get sessionsIncludingAutomationRuns(): IAgentSession[] {
		return this._dedupeMigratedCopilotCliSessions(Array.from(this._sessions.values()));
	}

	private readonly resolvers = this._register(new DisposableMap<string, ThrottledDelayer<void>>());
	private readonly pendingResolutions = new Map<string, IProviderResolution>();

	private readonly cache: AgentSessionsCache;
	private readonly logger: AgentSessionsLogger;

	constructor(
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IProductService private readonly productService: IProductService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
	) {
		super();

		this._sessions = new ResourceMap<IInternalAgentSession>();

		this.cache = this.instantiationService.createInstance(AgentSessionsCache);
		this.sessionStates = this.cache.loadSessionStates();
		for (const data of this.cache.loadCachedSessions()) {
			const session = this.toAgentSession(data);
			this._sessions.set(session.resource, session);
		}

		this.logger = this._register(this.instantiationService.createInstance(
			AgentSessionsLogger,
			() => ({
				sessions: this._sessions.values(),
				sessionStates: this.sessionStates,
			})
		));
		this.logger.logAllStatsIfTrace('Loaded cached sessions');

		this.readDateBaseline = this.resolveReadDateBaseline(); // we use this to account for bugfixes in the read/unread tracking
		this.loadMigratedReadResources();

		this.registerListeners();
	}

	private registerListeners(): void {

		// Sessions updates
		// Registration already refreshes the controller; reading its items waits for that refresh.
		this._register(this.chatSessionsService.onDidChangeItemsProviders(({ chatSessionType }) => this.resolveProvider(chatSessionType, { resolveItems: true })));
		this._register(this.chatSessionsService.onDidChangeAvailability(() => this.resolve(undefined, undefined, 'automatic')));
		this._register(this.chatSessionsService.onDidChangeSessionItems((delta) => {
			const changedChatSessionTypes = new Set<string>();

			for (const resource of delta.addedOrUpdated ?? []) {
				changedChatSessionTypes.add(getChatSessionType(resource.resource));
			}

			for (const resource of delta.removed ?? []) {
				changedChatSessionTypes.add(getChatSessionType(resource));
			}

			for (const chatSessionType of changedChatSessionTypes) {
				this.resolveProvider(chatSessionType, {});
			}
		}));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.resolve(undefined, undefined, 'automatic')));
		this._register(this.workspaceTrustManagementService.onDidChangeTrust(() => this.resolve(undefined, undefined, 'automatic')));

		// State
		this._register(this.storageService.onWillSaveState(() => {
			this.cache.saveCachedSessions(Array.from(this._sessions.values()));
			this.cache.saveSessionStates(this.sessionStates);
		}));
	}

	getSession(resource: URI): IAgentSession | undefined {
		const session = this._sessions.get(resource);
		if (session) {
			return session;
		}

		for (const parent of this._sessions.values()) {
			const child = parent.children?.find(child => isEqual(child.resource, resource));
			if (child) {
				return child;
			}
		}
		return undefined;
	}

	/**
	 * Lists each legacy Copilot CLI session once. The extension-host `copilotcli:`
	 * row is hidden once its agent-host `agent-host-copilotcli:` twin has been
	 * adopted; while the twin is still un-opened, the twin is hidden instead (see
	 * {@link dedupeMigratedCopilotCliSessions}).
	 *
	 * A legacy row with no twin yet stays visible: opening it redirects through the
	 * agent host and adopts it, so it is never a dead end.
	 *
	 * Only display is deduped; {@link getSession} and the cache use the full map.
	 */
	private _dedupeMigratedCopilotCliSessions(sessions: IAgentSession[]): IAgentSession[] {
		return dedupeMigratedCopilotCliSessions(sessions, session => session.resource, session => session.metadata?.[SESSION_META_EHCLI_ADOPTABLE_KEY] === true);
	}

	private _changedSignal: IObservable<void> | undefined;
	private readonly _sessionObservables = new ResourceMap<IObservable<IAgentSession | undefined>>();
	private readonly _resolvedResources = new ResourceSet();

	observeSession(resource: URI): IObservable<IAgentSession | undefined> {
		// Trigger resolve if not yet resolved for this resource (or if
		// the guard was cleared after a provider refresh). This is
		// separated from the observable cache so that re-calls after a
		// refresh re-trigger the resolve RPC even though the observable
		// already exists.
		if (!this._resolvedResources.has(resource)) {
			this._resolvedResources.add(resource);
			const sessionType = getChatSessionType(resource);
			this.chatSessionsService.resolveChatSessionItem(sessionType, resource, CancellationToken.None)
				.catch(error => this.logger.logIfTrace(`observeSession: resolve failed for ${resource.toString()}: ${error instanceof Error ? error.message : String(error)}`));
		}

		let observable = this._sessionObservables.get(resource);
		if (!observable) {
			this._changedSignal ??= observableSignalFromEvent('agentSessionsChanged', this.onDidChangeSessions);
			const signal = this._changedSignal;
			observable = derived(reader => {
				signal.read(reader);
				return this.getSession(resource);
			});
			this._sessionObservables.set(resource, observable);
		}
		return observable;
	}

	async resolve(provider: string | string[] | undefined, onError?: (error: unknown) => void, reason: AgentSessionRefreshReason = 'manual'): Promise<void> {
		const providers = Array.isArray(provider)
			? provider
			: provider !== undefined
				? [provider]
				: this.chatSessionsService.getRegisteredChatSessionItemProviders();

		const results = await Promise.all(providers.map(provider => this.resolveProvider(provider, { refreshReason: reason })));
		for (const errors of results) {
			for (const error of errors) {
				onError?.(error);
			}
		}
	}

	private async resolveProvider(provider: string, options: { refreshReason?: AgentSessionRefreshReason; resolveItems?: boolean }): Promise<readonly unknown[]> {
		if (this.chatEntitlementService.sentiment.hidden) {
			return []; // don't resolve if AI features are disabled
		}

		const resolution: IProviderResolution = this.pendingResolutions.get(provider) ?? { refreshReason: undefined, resolveItems: false, errors: [] };
		this.pendingResolutions.set(provider, resolution);

		// A later automatic refresh or cache reread must not replace a queued manual refresh.
		if (options.refreshReason !== undefined && resolution.refreshReason !== 'manual') {
			resolution.refreshReason = options.refreshReason;
		}
		if (options.resolveItems) {
			resolution.resolveItems = true;
		}

		let resolver = this.resolvers.get(provider);
		if (!resolver) {
			resolver = new ThrottledDelayer<void>(500);
			this.resolvers.set(provider, resolver);
		}

		await resolver.trigger(async token => {
			// An earlier queued task may have completed this batch before this caller's delay expires.
			if (this.pendingResolutions.get(provider) !== resolution) {
				return;
			}
			this.pendingResolutions.delete(provider);
			if (token.isCancellationRequested || this.lifecycleService.willShutdown) {
				return;
			}

			try {
				this._onWillResolve.fire(provider);
				await this.doResolveProvider(provider, resolution, token, error => resolution.errors.push(error));
			} catch (error) {
				this.logger.logIfTrace(`Error resolving sessions for provider ${provider}: ${error instanceof Error ? error.stack : String(error)}`);
				resolution.errors.push(error);
			} finally {
				this._onDidResolve.fire(provider);
			}
		});
		return resolution.errors;
	}

	private async doResolveProvider(provider: string, options: { refreshReason: AgentSessionRefreshReason | undefined; resolveItems: boolean }, token: CancellationToken, onError: (error: unknown) => void): Promise<void> {
		if (options.refreshReason !== undefined) {
			await this.chatSessionsService.refreshChatSessionItems([provider], token, onError, options.refreshReason);
			this.resolveObservedSessionItems(provider);
		}

		const mapSessionContributionToType = new Map<string, ResolvedChatSessionsExtensionPoint>();
		for (const contribution of this.chatSessionsService.getAllChatSessionContributions()) {
			mapSessionContributionToType.set(contribution.type, contribution);
		}

		// Phase 1: Fetch new items for this provider (async, may interleave with other providers)
		const sessions = new ResourceMap<IInternalAgentSession>();
		for await (const { chatSessionType, items: providerSessions } of this.chatSessionsService.getChatSessionItems([provider], token, onError)) {
			if (token.isCancellationRequested) {
				return;
			}

			for (const session of providerSessions) {
				let icon: ThemeIcon;
				let providerLabel: string;
				const agentSessionProvider = getAgentSessionProvider(chatSessionType);
				if (agentSessionProvider !== undefined) {
					providerLabel = getAgentSessionProviderName(agentSessionProvider);
					icon = getAgentSessionProviderIcon(agentSessionProvider);
				} else {
					providerLabel = mapSessionContributionToType.get(chatSessionType)?.name ?? chatSessionType;
					icon = session.iconPath ?? Codicon.terminal;
				}

				const toInternalSession = (item: IChatSessionItem, parentSession?: { readonly resource: URI; readonly label: string }): IInternalAgentSessionData => {
					const previous = parentSession
						? this.getSession(item.resource)
						: this._sessions.get(item.resource);
					const changes = item.changes ?? getAgentChangesSummary(previous?.changes);
					const normalizedChanges = changes && !(changes instanceof Array)
						? { files: changes.files, insertions: changes.insertions, deletions: changes.deletions }
						: changes;
					const shouldKeepOpenSessionRead = item.isRead === false
						&& this.chatSessionsService.canSetChatSessionItemRead(item.resource)
						&& !this.explicitlyMarkedUnreadSessions.has(item.resource)
						&& !!this.chatWidgetService.getWidgetBySessionResource(item.resource);
					if (shouldKeepOpenSessionRead) {
						this.chatSessionsService.setChatSessionItemRead(item.resource, true);
					}
					if (item.isRead) {
						this.explicitlyMarkedUnreadSessions.delete(item.resource);
					}

					const label = item.label.split('\n')[0];
					return {
						providerType: chatSessionType,
						providerLabel,
						resource: item.resource,
						label,
						description: item.description,
						icon: item.iconPath ?? icon,
						badge: item.badge,
						tooltip: item.tooltip,
						status: item.status ?? AgentSessionStatus.Completed,
						statusKnown: item.status !== undefined,
						archived: item.archived,
						pinnedAt: item.pinnedAt,
						canArchive: item.canArchive,
						providerIsRead: shouldKeepOpenSessionRead ? true : item.isRead,
						timing: item.timing,
						changes: normalizedChanges,
						metadata: item.metadata,
						legacyResource: item.legacyResource,
						parentSession,
						children: item.children?.map(child => toInternalSession(child, {
							resource: item.resource,
							label,
						})),
					};
				};

				sessions.set(session.resource, this.toAgentSession(toInternalSession(session)));
			}
		}

		if (options.resolveItems && options.refreshReason === undefined) {
			this.resolveObservedSessionItems(provider);
		}

		// Phase 2: Atomically update sessions (sync - reads latest this._sessions
		// so concurrent updateItems calls for other providers don't lose data)

		// Providers that register their session items dynamically (notably the
		// agent host, e.g. `agent-host-copilotcli` and remote `remote-<auth>-…`)
		// are neither built-in nor static contributions, so they are preserved
		// via the live registration signal — otherwise a sibling provider's
		// partial refresh would drop their rows (sessions vanishing mid-migration).
		// Read registrations and contributions after Phase 1: it can wait for this
		// provider's extension to activate, while other providers register and add rows.
		const registeredProviders = new Set(this.chatSessionsService.getRegisteredChatSessionItemProviders());
		const contributedProviders = new Set(this.chatSessionsService.getAllChatSessionContributions().map(contribution => contribution.type));
		let preservedViaRegistration = 0;
		for (const [, session] of this._sessions) {
			if (session.providerType !== provider && !sessions.has(session.resource)) {
				const knownProvider = isBuiltInAgentSessionProvider(session.providerType) || contributedProviders.has(session.providerType);
				if (knownProvider || registeredProviders.has(session.providerType)) {
					sessions.set(session.resource, session);
					// Count rows kept only because their provider is live-registered
					// (e.g. agent-host): the old condition dropped these, causing the
					// mid-migration vanish. A non-zero count means the fix engaged.
					if (!knownProvider) {
						preservedViaRegistration++;
					}
				}
			}
		}
		if (preservedViaRegistration > 0) {
			this.logger.logIfTrace(`doResolveProvider(${provider}): preserved ${preservedViaRegistration} live-registered session(s) across a sibling refresh (would have dropped before the preservation fix)`);
		}
		for (const resource of this.explicitlyMarkedUnreadSessions) {
			if (!sessions.has(resource)) {
				this.explicitlyMarkedUnreadSessions.delete(resource);
			}
		}

		const sessionsWithChangedArchivedState: IInternalAgentSession[] = [];
		for (const [, session] of sessions) {
			const previousSession = this._sessions.get(session.resource);
			if (previousSession && this.isArchived(previousSession) !== this.isArchived(session)) {
				sessionsWithChangedArchivedState.push(session);
			}
		}

		this._sessions = sessions;
		this._resolved = true;

		this.migrateReadStateToProvider(sessions.values());

		this.logger.logAllStatsIfTrace('Sessions resolved from providers');

		for (const session of sessionsWithChangedArchivedState) {
			this._onDidChangeSessionArchivedState.fire(session);
		}
		this._onDidChangeSessions.fire();
	}

	/** Refreshes lazy properties after a provider has populated its items. */
	private resolveObservedSessionItems(provider: string): void {
		for (const resource of [...this._resolvedResources]) {
			if (getChatSessionType(resource) === provider) {
				this._resolvedResources.delete(resource);
				if (this._sessionObservables.has(resource)) {
					this.observeSession(resource);
				}
			}
		}
	}

	private toAgentSession(data: IInternalAgentSessionData): IInternalAgentSession {
		if (data.pinnedAt !== undefined && (data.pinnedAt !== null || data.archived)) {
			const state = this.resolveStateEntry(data);
			if (state?.pinned) {
				this.sessionStates.set(data.resource, { ...state, pinned: false });
			}
		}
		return {
			...data,
			children: data.children?.map(child => this.toAgentSession(child)),
			isArchived: () => this.isArchived(data),
			setArchived: (archived: boolean) => this.setArchived(data, archived),
			isPinned: () => this.isPinned(data),
			setPinned: (pinned: boolean) => this.setPinned(data, pinned),
			isRead: () => this.isRead(data),
			isMarkedUnread: () => this.isMarkedUnread(data),
			setRead: (read: boolean) => this.setRead(data, read),
		};
	}

	//#region States

	private static readonly UNREAD_MARKER = -1;

	private readonly sessionStates: ResourceMap<IAgentSessionState>;
	private readonly explicitlyMarkedUnreadSessions = new ResourceSet();

	/**
	 * Resolve the state entry for a session, honoring a one-way migration from
	 * {@link IAgentSessionData.legacyResource} when no entry yet exists for the
	 * session's current resource. Adopts the legacy entry forward (copies it onto
	 * the current resource key and removes the legacy entry). Returns undefined if
	 * neither a current nor a legacy entry exists.
	 *
	 * A migrated Copilot CLI session (`copilotcli:` → `agent-host-copilotcli:`)
	 * changes scheme, so it inherits the pin and the stored read date: the local
	 * store owns the pin, and the read date feeds the one-time hand-off of read
	 * state to the agent host. Archived state is owned by the agent host. The
	 * legacy entry is kept so the legacy row keeps its state if migration is
	 * turned off again.
	 */
	private resolveStateEntry(session: IInternalAgentSessionData): IAgentSessionState | undefined {
		const own = this.sessionStates.get(session.resource);
		if (own !== undefined) {
			return own;
		}
		const migratedFrom = legacyCopilotCliResource(session.resource);
		const migratedState = migratedFrom ? this.sessionStates.get(migratedFrom) : undefined;
		if (migratedState && (migratedState.pinned || migratedState.read !== undefined)) {
			this.sessionStates.set(session.resource, {
				...(migratedState.pinned ? { pinned: true } : {}),
				...(migratedState.read !== undefined ? { read: migratedState.read } : {}),
			});
			return this.sessionStates.get(session.resource);
		}
		const previous = this.chatSessionsService.getPreviousChatSessionResource?.(session.resource);
		const legacy = previous ?? session.legacyResource;
		if (!legacy) {
			return undefined;
		}
		if ((!previous && legacy.scheme !== session.resource.scheme) || legacy.toString() === session.resource.toString()) {
			return undefined;
		}
		const prev = this.sessionStates.get(legacy);
		if (prev === undefined) {
			return undefined;
		}
		this.sessionStates.set(session.resource, { ...prev });
		this.sessionStates.delete(legacy);
		return this.sessionStates.get(session.resource);
	}

	private isArchived(session: IInternalAgentSessionData): boolean {
		if (this.chatSessionsService.canSetChatSessionItemArchived(session.resource)) {
			return Boolean(session.archived);
		}
		return this.resolveStateEntry(session)?.archived ?? Boolean(session.archived);
	}

	private setArchived(session: IInternalAgentSessionData, archived: boolean): void {
		if (archived) {
			this.setRead(session, true); // mark as read when archiving
		}

		if (archived === this.isArchived(session)) {
			return; // no change
		}

		if (this.chatSessionsService.canSetChatSessionItemArchived(session.resource)) {
			this.chatSessionsService.setChatSessionItemArchived(session.resource, archived);
			return;
		}

		const state = this.resolveStateEntry(session) ?? {};
		this.sessionStates.set(session.resource, { ...state, archived });

		const agentSession = this._sessions.get(session.resource);
		if (agentSession) {
			this._onDidChangeSessionArchivedState.fire(agentSession);
		}

		this._onDidChangeSessions.fire();
	}

	private isPinned(session: IInternalAgentSessionData): boolean {
		return typeof session.pinnedAt === 'number' || this.resolveStateEntry(session)?.pinned === true;
	}

	private setPinned(session: IInternalAgentSessionData, pinned: boolean): Promise<void> | void {
		const state = this.resolveStateEntry(session);
		if (session.pinnedAt !== undefined && !state?.pinned) {
			return this.chatSessionsService.setChatSessionItemPinned(session.resource, pinned);
		}
		if (pinned === (state?.pinned ?? false)) {
			return; // no change
		}

		this.sessionStates.set(session.resource, { ...state, pinned });

		this._onDidChangeSessions.fire();
	}

	private isMarkedUnread(session: IInternalAgentSessionData): boolean {
		if (this.ownsReadState(session) || this.isUnopenedMigratedCopilotCli(session)) {
			return !this.isRead(session);
		}

		return this.resolveStateEntry(session)?.read === AgentSessionsModel.UNREAD_MARKER;
	}

	/**
	 * Whether the session's provider owns read state. When it does the value is
	 * shared with every other client on the same backend (the agent window, or
	 * another window on the same agent host), so the local heuristics below must
	 * not second-guess it.
	 */
	private ownsReadState(session: IInternalAgentSessionData): boolean {
		return this.chatSessionsService.canSetChatSessionItemRead(session.resource);
	}

	private isRead(session: IInternalAgentSessionData): boolean {
		if (this.isArchived(session)) {
			return true; // archived sessions are always read
		}

		if (this.isUnopenedMigratedCopilotCli(session)) {
			// The agent host drops read toggles on these rows, so local state
			// (including what the legacy row had) wins over its default.
			const storedReadDate = this.resolveStateEntry(session)?.read;
			if (storedReadDate === AgentSessionsModel.UNREAD_MARKER) {
				return false;
			}
			if (storedReadDate !== undefined && this.localReadDateCoversActivity(session, storedReadDate)) {
				return true;
			}
			return session.providerIsRead ?? true;
		}

		if (this.ownsReadState(session)) {
			// Not yet reported (e.g. just created in this window): treat as read.
			return session.providerIsRead ?? true;
		}

		const storedReadDate = this.resolveStateEntry(session)?.read;
		if (storedReadDate === AgentSessionsModel.UNREAD_MARKER) {
			return false;
		}

		if (this.localReadDateCoversActivity(session, storedReadDate)) {
			return true;
		}

		// Never consider a session as unread if its connected to a widget
		return !!this.chatWidgetService.getWidgetBySessionResource(session.resource);
	}

	/** Grace window absorbing a click away from a session just before it finishes. */
	private static readonly READ_GRACE_WINDOW = 2000;

	/**
	 * Whether the locally-stored read timestamp covers the session's last
	 * activity. Falls back to the read-date baseline when nothing is stored.
	 */
	private localReadDateCoversActivity(session: IInternalAgentSessionData, storedReadDate: number | undefined): boolean {
		const readDate = Math.max(storedReadDate ?? 0, this.readDateBaseline);
		return readDate >= this.sessionTimeForReadStateTracking(session) - AgentSessionsModel.READ_GRACE_WINDOW;
	}

	private sessionTimeForReadStateTracking(session: IInternalAgentSessionData): number {
		return session.timing.lastRequestEnded ?? session.timing.created;
	}

	private setRead(session: IInternalAgentSessionData, read: boolean, skipEvent?: boolean): void {
		if (this.ownsReadState(session) && !this.isUnopenedMigratedCopilotCli(session)) {
			if (read) {
				this.explicitlyMarkedUnreadSessions.delete(session.resource);
			} else {
				this.explicitlyMarkedUnreadSessions.add(session.resource);
			}
			if (read === (session.providerIsRead ?? true)) {
				return; // no change
			}
			// The provider echoes the value back through a session-item change
			// event, so there is no local state to write and no event to fire.
			this.chatSessionsService.setChatSessionItemRead(session.resource, read);
			return;
		}

		// Adopt any legacy state forward first so we don't establish an own entry
		// under the current resource and orphan the legacy one.
		const state = this.resolveStateEntry(session) ?? {};

		let newRead: number;
		if (read) {
			newRead = Math.max(Date.now(), this.sessionTimeForReadStateTracking(session));

			if (typeof state.read === 'number' && state.read >= newRead) {
				return; // already read with a sufficient timestamp
			}
		} else {
			newRead = AgentSessionsModel.UNREAD_MARKER;
			if (state.read === AgentSessionsModel.UNREAD_MARKER) {
				return; // already unread
			}
		}

		this.sessionStates.set(session.resource, { ...state, read: newRead });

		if (!skipEvent) {
			this._onDidChangeSessions.fire();
		}
	}

	private static readonly READ_MIGRATION_DONE_KEY = 'agentSessions.providerReadMigration';

	private readonly migratedReadResources = new ResourceSet();

	/**
	 * One-time hand-off of locally-tracked read state to providers that own it,
	 * so sessions read before the provider took ownership don't all resurface as
	 * unread. Only ever promotes to read, and runs at most once per session so a
	 * later "Mark as Unread" is not undone on the next refresh. Un-opened
	 * migrated Copilot CLI sessions are skipped (see {@link isUnopenedMigratedCopilotCli}).
	 *
	 * The ledger is application-scoped even though the local state it hands off
	 * is per-workspace: the provider-owned state it writes to is global, so a
	 * second workspace that can see the same session (an empty window lists them
	 * all) must not migrate it again and re-promote a deliberate "Mark as Unread".
	 */
	private migrateReadStateToProvider(sessions: Iterable<IInternalAgentSessionData>): void {
		let changed = false;
		for (const session of sessions) {
			if (this.migratedReadResources.has(session.resource) || !this.ownsReadState(session)) {
				continue;
			}

			// The agent host drops read toggles on an un-opened legacy row, and
			// its read state is kept locally until then (see `isRead`); opening
			// marks it read. Leave the one-shot hand-off for later.
			if (this.isUnopenedMigratedCopilotCli(session)) {
				continue;
			}

			// Not reported yet (e.g. carried over from a cache predating this
			// field). Consuming the one-shot flag now would drop the hand-off when
			// the real value arrives.
			if (session.providerIsRead === undefined) {
				continue;
			}

			this.migratedReadResources.add(session.resource);
			changed = true;

			if (session.providerIsRead) {
				continue; // already read on the backend — nothing to hand off
			}

			// `isRead()` can't be used here — it already defers to the provider.
			const storedReadDate = this.resolveStateEntry(session)?.read;
			if (storedReadDate === AgentSessionsModel.UNREAD_MARKER) {
				continue; // explicitly marked unread locally — leave it unread
			}
			if (this.localReadDateCoversActivity(session, storedReadDate)) {
				this.chatSessionsService.setChatSessionItemRead(session.resource, true);
			}
		}

		if (changed) {
			this.storageService.store(
				AgentSessionsModel.READ_MIGRATION_DONE_KEY,
				JSON.stringify(Array.from(this.migratedReadResources).map(resource => resource.toString())),
				StorageScope.APPLICATION,
				StorageTarget.MACHINE);
		}
	}

	/**
	 * Whether this is a migrated Copilot CLI session the agent host lists but
	 * that has not been opened (adopted) yet. The host deliberately drops read
	 * toggles on such rows so listing cannot adopt them, so their read state is
	 * kept in the local store until they are opened.
	 */
	private isUnopenedMigratedCopilotCli(session: IInternalAgentSessionData): boolean {
		return session.metadata?.[SESSION_META_EHCLI_ADOPTABLE_KEY] === true && legacyCopilotCliResource(session.resource) !== undefined;
	}

	private loadMigratedReadResources(): void {
		const raw = this.storageService.get(AgentSessionsModel.READ_MIGRATION_DONE_KEY, StorageScope.APPLICATION);
		if (!raw) {
			return;
		}
		try {
			for (const entry of JSON.parse(raw) as string[]) {
				this.migratedReadResources.add(URI.parse(entry));
			}
		} catch {
			// Ignore a corrupt entry: the worst case is re-running an additive migration.
		}
	}

	private static readonly READ_DATE_BASELINE_KEY = 'agentSessions.readDateBaseline2';

	private readonly readDateBaseline: number;

	private resolveReadDateBaseline(): number {
		let readDateBaseline = this.storageService.getNumber(AgentSessionsModel.READ_DATE_BASELINE_KEY, StorageScope.WORKSPACE, 0);
		if (readDateBaseline > 0) {
			return readDateBaseline; // already resolved
		}

		// For stable, preserve unread state for sessions from the last 7 days
		// For other qualities, mark all sessions as read
		readDateBaseline = this.productService.quality === 'stable'
			? Date.now() - (7 * 24 * 60 * 60 * 1000)
			: Date.now();

		this.storageService.store(AgentSessionsModel.READ_DATE_BASELINE_KEY, readDateBaseline, StorageScope.WORKSPACE, StorageTarget.MACHINE);

		return readDateBaseline;
	}

	//#endregion
}

//#region Sessions Cache

interface ISerializedAgentSession {

	readonly providerType: string;
	readonly providerLabel: string;

	readonly resource: UriComponents /* old shape */ | string /* new shape that is more compact */;

	readonly status: AgentSessionStatus;
	readonly statusKnown?: boolean;

	readonly tooltip?: string | IMarkdownString;

	readonly label: string;
	readonly description?: string | IMarkdownString;
	readonly badge?: string | IMarkdownString;
	readonly icon: string;

	readonly archived: boolean | undefined;

	readonly isRead?: boolean;

	readonly metadata: { [key: string]: unknown } | undefined;
	readonly pinnedAt?: number | null;

	readonly legacyResource?: string;

	readonly timing: {
		readonly created: number;
		readonly lastRequestStarted?: number;
		readonly lastRequestEnded?: number;
	};

	readonly changes?: readonly IChatSessionFileChange[] | readonly IChatSessionFileChange2[] | {
		readonly files: number;
		readonly insertions: number;
		readonly deletions: number;
	};

	readonly children?: readonly ISerializedAgentSession[];
}

interface ISerializedAgentSessionState extends IAgentSessionState {
	readonly resource: UriComponents /* old shape */ | string /* new shape that is more compact */;
}

export class AgentSessionsCache {

	private static readonly SESSIONS_STORAGE_KEY = 'agentSessions.model.cache';
	private static readonly STATE_STORAGE_KEY = 'agentSessions.state.cache';

	constructor(
		@IStorageService private readonly storageService: IStorageService
	) { }

	//#region Sessions

	saveCachedSessions(sessions: IInternalAgentSessionData[]): void {
		const serialize = (session: IInternalAgentSessionData): ISerializedAgentSession => ({
			providerType: session.providerType,
			providerLabel: session.providerLabel,

			resource: session.resource.toString(),

			icon: session.icon.id,
			label: session.label,
			description: session.description,
			badge: session.badge,
			tooltip: session.tooltip,

			status: isSessionInProgressStatus(session.status) ? AgentSessionStatus.Completed : session.status, // never cache sessions as in progress, this needs to be live state
			statusKnown: session.statusKnown,
			archived: session.archived,
			pinnedAt: session.pinnedAt,
			isRead: session.providerIsRead,

			timing: session.timing,

			changes: getAgentChangesSummary(session.changes),
			metadata: session.metadata,
			legacyResource: session.legacyResource?.toString(),
			children: session.children?.map(serialize),
		});
		const serialized = sessions.map(serialize);

		this.storageService.store(AgentSessionsCache.SESSIONS_STORAGE_KEY, safeStringify(serialized), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	loadCachedSessions(): IInternalAgentSessionData[] {
		const sessionsCache = this.storageService.get(AgentSessionsCache.SESSIONS_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!sessionsCache) {
			return [];
		}

		try {
			const cached = JSON.parse(sessionsCache) as ISerializedAgentSession[];
			const deserialize = (session: ISerializedAgentSession, parentSession?: { readonly resource: URI; readonly label: string }): IInternalAgentSessionData => {
				const resource = typeof session.resource === 'string' ? URI.parse(session.resource) : URI.revive(session.resource);
				return {
					providerType: session.providerType,
					providerLabel: session.providerLabel,

					resource,

					icon: ThemeIcon.fromId(session.icon),
					label: session.label,
					description: session.description,
					badge: session.badge,
					tooltip: session.tooltip,

					status: session.status,
					statusKnown: session.statusKnown ?? parentSession === undefined,
					archived: session.archived,
					pinnedAt: session.pinnedAt,
					providerIsRead: session.isRead,

					timing: {
						created: session.timing.created ?? 0,
						lastRequestStarted: session.timing.lastRequestStarted,
						lastRequestEnded: session.timing.lastRequestEnded,
					},

					changes: getAgentChangesSummary(session.changes),
					metadata: session.metadata,
					legacyResource: session.legacyResource ? URI.parse(session.legacyResource) : undefined,
					parentSession,
					children: session.children?.map(child => deserialize(child, {
						resource,
						label: session.label,
					})),
				};
			};
			return cached.map(session => deserialize(session));
		} catch {
			return []; // invalid data in storage, fallback to empty sessions list
		}
	}

	//#endregion

	//#region States

	saveSessionStates(states: ResourceMap<IAgentSessionState>): void {
		const serialized: ISerializedAgentSessionState[] = Array.from(states.entries()).map(([resource, state]) => ({
			resource: resource.toString(),
			archived: state.archived,
			pinned: state.pinned,
			read: state.read
		}));

		this.storageService.store(AgentSessionsCache.STATE_STORAGE_KEY, JSON.stringify(serialized), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	loadSessionStates(): ResourceMap<IAgentSessionState> {
		const states = new ResourceMap<IAgentSessionState>();

		const statesCache = this.storageService.get(AgentSessionsCache.STATE_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!statesCache) {
			return states;
		}

		try {
			const cached = JSON.parse(statesCache) as ISerializedAgentSessionState[];

			for (const entry of cached) {
				states.set(typeof entry.resource === 'string' ? URI.parse(entry.resource) : URI.revive(entry.resource), {
					archived: entry.archived,
					pinned: entry.pinned,
					read: entry.read
				});
			}
		} catch {
			// invalid data in storage, fallback to empty states
		}

		return states;
	}

	//#endregion
}

//#endregion
