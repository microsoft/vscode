/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ISessionChangeEvent, ISessionModelPickerOptions, ISessionModelsSnapshot, ISessionsProvider, SessionMoveRefusedError } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ChatInteractivity, ChatModelSource, DEFAULT_CHAT_CAPABILITIES, IChat, ISession, ISessionEnvironment, ISessionType, ISessionWorkspace, SessionStatus, toSessionId } from '../../../../../workbench/services/sessions/common/session.js';
import { getSessionApplication } from '../../../../../workbench/services/sessions/common/sessionApplication.js';

export const MOCK_SESSIONS_PROVIDER_ID = 'mock-sessions';
const MOCK_SESSION_SCHEME = 'mock-session';

/** A workspace of the mock sessions file. */
export interface IMockSessionsWorkspace {
	readonly label: string;
	/** Absolute path, or a path starting with `~/` for the user's home. */
	readonly folder: string;
	/** GitHub repository as `owner/name`. */
	readonly repository?: string;
}

/** A session of the mock sessions file. Times are minutes before the file was loaded. */
export interface IMockSessionData {
	readonly id: string;
	readonly title: string;
	/** Key into {@link IMockSessionsFile.workspaces}. */
	readonly workspace?: string;
	readonly branch?: string;
	readonly status?: 'working' | 'needsInput' | 'done' | 'error';
	readonly description?: string;
	readonly createdAgo?: number;
	readonly updatedAgo?: number;
	readonly isRead?: boolean;
	readonly archived?: boolean;
	readonly quickChat?: boolean;
	readonly automation?: boolean;
	readonly environment?: string;
	readonly harness?: string;
	readonly changes?: { readonly files: number; readonly insertions: number; readonly deletions: number };
	readonly pr?: { readonly number: number; readonly state?: 'open' | 'closed' | 'merged'; readonly title?: string };
	/** Seed values for list-owned state of prototypes; the provider itself ignores them. */
	readonly priority?: string;
	readonly tags?: readonly string[];
	/** Whether the session's agent set its tags and priority, which then show as its suggestions. */
	readonly tagsBy?: 'user' | 'agent';
	/** When the session's agent declared it done, for the Auto Done prototype. */
	readonly doneWhen?: 'prMerged' | 'answerRead' | 'manual';
}

export interface IMockSessionsFile {
	readonly workspaces?: Readonly<Record<string, IMockSessionsWorkspace>>;
	readonly sessions: readonly IMockSessionData[];
	/** Saved views to seed for the tags prototype. */
	readonly views?: readonly { readonly label: string; readonly query: string; readonly icon?: string }[];
}

interface IMockSessionEntry {
	readonly data: IMockSessionData;
	readonly session: ISession;
	readonly title: ISettableObservable<string>;
	readonly isRead: ISettableObservable<boolean>;
	readonly isArchived: ISettableObservable<boolean>;
	readonly status: ISettableObservable<SessionStatus>;
	readonly updatedAt: ISettableObservable<Date>;
	readonly description: ISettableObservable<MarkdownString | undefined>;
	readonly lastTurnEnd: ISettableObservable<Date | undefined>;
	readonly pullRequestState: ISettableObservable<'open' | 'closed' | 'merged'>;
}

/** Activity the development commands simulate on a mock session, as its agent or the user would cause it. */
export type MockSessionActivity = 'needsInput' | 'finished' | 'failed' | 'working' | 'merged';

function toStatus(status: IMockSessionData['status']): SessionStatus {
	switch (status) {
		case 'working': return SessionStatus.InProgress;
		case 'needsInput': return SessionStatus.NeedsInput;
		case 'error': return SessionStatus.Error;
		default: return SessionStatus.Completed;
	}
}

export function getMockSessionResource(id: string): URI {
	return URI.from({ scheme: MOCK_SESSION_SCHEME, path: `/${id}` });
}

export function getMockSessionId(id: string): string {
	return toSessionId(MOCK_SESSIONS_PROVIDER_ID, getMockSessionResource(id));
}

/**
 * A development-only sessions provider that lists sessions described in a JSON file, so the Sessions list can be
 * explored with a realistic, reproducible catalog. Its sessions have no conversation.
 */
export class MockSessionsProvider extends Disposable implements ISessionsProvider {

	readonly id = MOCK_SESSIONS_PROVIDER_ID;
	readonly label = localize('mockSessions.label', "Mock Sessions");
	readonly environment: ISessionEnvironment = { id: 'local', label: localize('mockSessions.environment', "This Computer") };
	readonly icon = Codicon.beaker;
	readonly order = 1000;
	readonly sessionTypes: readonly ISessionType[] = [];
	readonly onDidChangeSessionTypes = Event.None;
	readonly onDidMoveChat = Event.None;
	readonly onDidChangeModels = Event.None;
	readonly browseActions = [];
	readonly supportsWorkspaceSelection = false;

	private readonly _onDidChangeSessions = this._register(new Emitter<ISessionChangeEvent>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private readonly _entries = new Map<string, IMockSessionEntry>();

	constructor(file: IMockSessionsFile, userHome: URI, now: number = Date.now()) {
		super();
		for (const data of file.sessions) {
			const entry = this._createEntry(data, file.workspaces ?? {}, userHome, now);
			this._entries.set(entry.session.sessionId, entry);
		}
	}

	/** The mock data of each listed session, by session id, for seeding prototype state. */
	getMockData(): ReadonlyMap<string, IMockSessionData> {
		return new Map([...this._entries].map(([sessionId, entry]) => [sessionId, entry.data]));
	}

	getSessions(): ISession[] {
		return [...this._entries.values()].map(entry => entry.session);
	}

	getSession(resource: URI): ISession | undefined {
		return this._entries.get(toSessionId(this.id, resource))?.session;
	}

	private _createEntry(data: IMockSessionData, workspaces: Readonly<Record<string, IMockSessionsWorkspace>>, userHome: URI, now: number): IMockSessionEntry {
		const resource = getMockSessionResource(data.id);
		const sessionId = toSessionId(this.id, resource);
		const createdAt = new Date(now - (data.createdAgo ?? data.updatedAgo ?? 0) * 60_000);
		const updatedAt = new Date(now - (data.updatedAgo ?? 0) * 60_000);
		const title = observableValue('mockSessionTitle', data.title);
		const isRead = observableValue('mockSessionIsRead', data.isRead ?? true);
		const isArchived = observableValue('mockSessionIsArchived', data.archived ?? false);
		const status = observableValue('mockSessionStatus', toStatus(data.status));
		const updatedAtObservable = observableValue('mockSessionUpdatedAt', updatedAt);
		const workspaceData = data.workspace ? workspaces[data.workspace] : undefined;
		const pullRequestState = observableValue<'open' | 'closed' | 'merged'>('mockSessionPullRequestState', data.pr?.state ?? 'open');
		const workspace = workspaceData && !data.quickChat ? this._createWorkspace(workspaceData, data, userHome, pullRequestState) : undefined;
		const description = observableValue<MarkdownString | undefined>('mockSessionDescription', data.description ? new MarkdownString(data.description) : undefined);
		const lastTurnEnd = observableValue<Date | undefined>('mockSessionLastTurnEnd', data.status === 'working' ? undefined : updatedAt);

		const mainChat: IChat = {
			resource: getMockSessionResource(`${data.id}/main`),
			createdAt,
			workspace: constObservable(workspace),
			title,
			updatedAt: updatedAtObservable,
			status,
			changes: constObservable([]),
			changesets: constObservable([]),
			checkpoints: constObservable(undefined),
			modelId: constObservable(undefined),
			modelSource: constObservable(undefined),
			mode: constObservable(undefined),
			isArchived,
			isRead,
			interactivity: constObservable(ChatInteractivity.Full),
			description,
			lastTurnEnd,
			capabilities: constObservable(DEFAULT_CHAT_CAPABILITIES),
		};

		const session: ISession = {
			sessionId,
			resource,
			providerId: this.id,
			sessionType: 'mock',
			harness: data.harness ?? 'copilot',
			environment: data.environment ?? 'local',
			application: constObservable(getSessionApplication('vscode')),
			icon: Codicon.beaker,
			createdAt,
			workspace: constObservable(workspace),
			isQuickChat: constObservable(!!data.quickChat),
			isAutomation: constObservable(!!data.automation),
			title,
			updatedAt: updatedAtObservable,
			status,
			changesSummary: constObservable(data.changes ? { files: data.changes.files, additions: data.changes.insertions, deletions: data.changes.deletions } : undefined),
			modelId: constObservable(undefined),
			mode: constObservable(undefined),
			loading: constObservable(false),
			isArchived,
			isRead,
			description,
			lastTurnEnd,
			chats: constObservable([mainChat]),
			mainChat: constObservable(mainChat),
			capabilities: constObservable({ supportsMultipleChats: false, supportsRename: true, supportsDelete: true }),
		};
		return { data, session, title, isRead, isArchived, status, updatedAt: updatedAtObservable, description, lastTurnEnd, pullRequestState };
	}

	/** Simulates what the session's agent would do, so prototypes can be tried against a changing catalog. */
	simulateActivity(sessionId: string, activity: MockSessionActivity): void {
		const entry = this._getEntry(sessionId);
		const now = new Date();
		transaction(tx => {
			entry.updatedAt.set(now, tx);
			entry.isArchived.set(false, tx);
			switch (activity) {
				case 'needsInput':
					entry.status.set(SessionStatus.NeedsInput, tx);
					entry.description.set(new MarkdownString(localize('mockSessions.needsInput', "Should I also update the tests?")), tx);
					entry.lastTurnEnd.set(now, tx);
					entry.isRead.set(false, tx);
					break;
				case 'finished':
					entry.status.set(SessionStatus.Completed, tx);
					entry.description.set(undefined, tx);
					entry.lastTurnEnd.set(now, tx);
					entry.isRead.set(false, tx);
					break;
				case 'failed':
					entry.status.set(SessionStatus.Error, tx);
					entry.description.set(new MarkdownString(localize('mockSessions.failed', "The turn was interrupted.")), tx);
					entry.lastTurnEnd.set(now, tx);
					entry.isRead.set(false, tx);
					break;
				case 'working':
					entry.status.set(SessionStatus.InProgress, tx);
					entry.description.set(new MarkdownString(localize('mockSessions.workingDescription', "Running the unit tests...")), tx);
					entry.lastTurnEnd.set(undefined, tx);
					break;
				case 'merged':
					// The user merged the session's pull request, so they have seen its result.
					entry.pullRequestState.set('merged', tx);
					entry.status.set(SessionStatus.Completed, tx);
					entry.description.set(undefined, tx);
					entry.isRead.set(true, tx);
					break;
			}
		});
		this._fireChanged([entry]);
	}

	private _createWorkspace(workspace: IMockSessionsWorkspace, data: IMockSessionData, userHome: URI, pullRequestState: ISettableObservable<'open' | 'closed' | 'merged'>): ISessionWorkspace {
		const root = workspace.folder.startsWith('~/')
			? URI.joinPath(userHome, workspace.folder.substring(2))
			: URI.file(workspace.folder);
		const [owner, repo] = workspace.repository?.split('/') ?? [];
		const pr = data.pr;
		const gitHubInfo = derived(reader => ({
			owner,
			repo,
			...(pr && owner && repo ? {
				pullRequests: [{
					owner,
					repo,
					number: pr.number,
					uri: URI.parse(`https://github.com/${owner}/${repo}/pull/${pr.number}`),
					title: pr.title ?? data.title,
					state: pullRequestState.read(reader),
					createdByThisSession: true,
				}],
			} : {}),
		}));
		return {
			uri: root,
			label: workspace.label,
			icon: Codicon.folder,
			folders: [{
				root,
				workingDirectory: root,
				name: workspace.label,
				description: undefined,
				gitRepository: owner && repo ? {
					uri: root,
					workTreeUri: undefined,
					branchName: data.branch,
					baseBranchName: 'main',
					gitHubInfo,
				} : undefined,
			}],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		};
	}

	private _fireChanged(entries: readonly IMockSessionEntry[]): void {
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: entries.map(entry => entry.session) });
	}

	private _getEntry(sessionId: string): IMockSessionEntry {
		const entry = this._entries.get(sessionId);
		if (!entry) {
			throw new Error(`Unknown mock session '${sessionId}'.`);
		}
		return entry;
	}

	async renameSession(sessionId: string, title: string): Promise<void> {
		const entry = this._getEntry(sessionId);
		entry.title.set(title, undefined);
		this._fireChanged([entry]);
	}

	renameChat(sessionId: string, _chatUri: URI, title: string): Promise<void> {
		return this.renameSession(sessionId, title);
	}

	async archiveSession(sessionId: string): Promise<void> {
		const entry = this._getEntry(sessionId);
		entry.isArchived.set(true, undefined);
		this._fireChanged([entry]);
	}

	async unarchiveSession(sessionId: string): Promise<void> {
		const entry = this._getEntry(sessionId);
		entry.isArchived.set(false, undefined);
		this._fireChanged([entry]);
	}

	async setSessionReadState(sessionId: string, isRead: boolean): Promise<void> {
		return this.setSessionsReadState([sessionId], isRead);
	}

	async setSessionsReadState(sessionIds: readonly string[], isRead: boolean): Promise<void> {
		const entries = sessionIds.map(sessionId => this._entries.get(sessionId)).filter(entry => !!entry);
		transaction(tx => {
			for (const entry of entries) {
				entry.isRead.set(isRead, tx);
			}
		});
		this._fireChanged(entries);
	}

	async deleteSession(sessionId: string): Promise<void> {
		return this.deleteSessions([sessionId]);
	}

	async deleteSessions(sessionIds: readonly string[]): Promise<void> {
		const removed: ISession[] = [];
		for (const sessionId of sessionIds) {
			const entry = this._entries.get(sessionId);
			if (entry) {
				this._entries.delete(sessionId);
				removed.push(entry.session);
			}
		}
		this._onDidChangeSessions.fire({ added: [], removed, changed: [] });
	}

	async deleteChat(): Promise<boolean> {
		return false;
	}

	canMoveChat(): boolean {
		return false;
	}

	async moveChat(): Promise<void> {
		throw new SessionMoveRefusedError(localize('mockSessions.noMove', "Mock sessions cannot be moved."));
	}

	canMoveSessionUnder(): boolean {
		return false;
	}

	async moveSessionUnder(): Promise<void> {
		throw new SessionMoveRefusedError(localize('mockSessions.noMove', "Mock sessions cannot be moved."));
	}

	resolveWorkspace(): ISessionWorkspace | undefined {
		return undefined;
	}

	getSessionTypes(): ISessionType[] {
		return [];
	}

	getModelsSnapshot(): ISessionModelsSnapshot {
		return { models: [], desiredModelResolution: { kind: 'notRequested' }, modelTarget: undefined };
	}

	getModelPickerOptions(): ISessionModelPickerOptions {
		return { showUnavailableFeatured: false, showManageModelsAction: false };
	}

	setModel(_sessionId: string, _chatResource: URI, _modelId: string, _source: ChatModelSource): void { }

	getNestedChatWorkspaceSupport(): undefined {
		return undefined;
	}

	private _unsupported(): never {
		throw new Error(localize('mockSessions.unsupported', "Mock sessions do not support this operation."));
	}

	createNewSession(): ISession { return this._unsupported(); }
	createQuickChat(): ISession { return this._unsupported(); }
	deleteNewSession(): void { }
	async createNewChat(): Promise<IChat> { return this._unsupported(); }
	async resolveNestedChatFolder(): Promise<never> { return this._unsupported(); }
	async getNestedChatBranches(): Promise<readonly string[]> { return []; }
	async applyNestedChatWorkspace(): Promise<void> { return this._unsupported(); }
	async forkChat(): Promise<IChat> { return this._unsupported(); }
	async createSideChat(): Promise<IChat> { return this._unsupported(); }
	async sendRequest(): Promise<ISession> { return this._unsupported(); }
}
