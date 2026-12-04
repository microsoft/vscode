/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { basename, getComparisonKey, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { isObject, isStringArray } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { getSessionWorktreeFolder, getWorktreeFilterKey, getWorktreeFilterOptions, getWorktreeSessionToOpen, ISessionWorktreeFolder, IWorktreeFilterSession, WorktreeLastSessions } from '../../../chat/common/sessionWorktreeFolders.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService, WorkbenchMode } from '../../../../../platform/workspace/common/workspace.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { getKnownSessionApplicationIdOrOther, getSessionApplication, UNKNOWN_SESSION_APPLICATION_ID } from '../../../../services/sessions/common/sessionApplication.js';
import { ISession, ISessionEnvironment } from '../../../../services/sessions/common/session.js';
import { isAgentHostProvider } from '../../common/agentHostSessionsProvider.js';
import { AutomationSessionsListMode, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING } from '../../common/sessionConfig.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { getSessionsTelemetryEnvironmentId } from '../../common/sessionsTelemetry.js';
import { matchesWindowWorkspaceFile } from '../../../chat/common/sessionWorkspaceFile.js';

export type SessionFilter =
	| { readonly kind: 'harness' | 'environment' | 'worktree'; readonly id: string }
	| { readonly kind: 'application'; readonly environment: string; readonly id: string };

export interface ISessionFilterOption {
	readonly filter: SessionFilter;
	readonly label: string;
	readonly group: string;
}

export interface IInboxWorkspaceFilter {
	readonly environment: string;
	readonly resource: string;
	readonly label: string;
	readonly description?: string;
	/**
	 * Whether {@link resource} is a `.code-workspace` file that scopes to the sessions created in it, as its row of the
	 * separate Workspaces header lists them, rather than a folder.
	 */
	readonly workspaceRow?: true;
}

export interface IInboxScope {
	readonly environment?: { readonly id: string; readonly label: string };
	readonly workspace?: IInboxWorkspaceFilter | 'none';
}

export function getInboxWorkspaceFilter(session: ISession, reader?: IReader): IInboxWorkspaceFilter | undefined {
	const workspace = session.workspace.read(reader);
	if (!workspace || session.isQuickChat?.read(reader)) {
		return undefined;
	}
	return {
		environment: session.environment,
		resource: getComparisonKey(workspace.uri),
		label: workspace.label,
		description: workspace.description ?? workspace.uri.path,
	};
}

export function getInboxWorkspaceOptions(sessions: readonly ISession[], extUri: IExtUri, environment?: string, reader?: IReader): IInboxWorkspaceFilter[] {
	const options = new Map<string, IInboxWorkspaceFilter>();
	for (const session of sessions) {
		const workspace = getInboxWorkspaceFilter(session, reader);
		if (workspace && (environment === undefined || workspace.environment === environment)) {
			options.set(JSON.stringify([workspace.environment, extUri.getComparisonKey(URI.parse(workspace.resource))]), workspace);
		}
	}
	return [...options.values()].sort(SessionsListFilters.compareInboxWorkspaces);
}

function isInboxScope(value: unknown): value is IInboxScope {
	if (!isObject(value)) {
		return false;
	}
	const environment = 'environment' in value ? value.environment : undefined;
	const workspace = 'workspace' in value ? value.workspace : undefined;
	return (environment === undefined || typeof environment === 'object' && environment !== null
		&& 'id' in environment && typeof environment.id === 'string' && environment.id.length > 0
		&& 'label' in environment && typeof environment.label === 'string')
		&& (workspace === undefined || workspace === 'none' || typeof workspace === 'object' && workspace !== null
			&& 'environment' in workspace && typeof workspace.environment === 'string'
			&& 'resource' in workspace && typeof workspace.resource === 'string' && workspace.resource.length > 0
			&& 'label' in workspace && typeof workspace.label === 'string'
			&& (!('description' in workspace) || workspace.description === undefined || typeof workspace.description === 'string')
			&& (!('workspaceRow' in workspace) || workspace.workspaceRow === undefined || workspace.workspaceRow === true));
}

export function sessionFilterKey(filter: SessionFilter): string {
	return JSON.stringify(filter.kind === 'application' ? [filter.kind, filter.environment, filter.id] : [filter.kind, filter.id]);
}

/** The option of the Labels filter for the sessions without a label; label ids are uuids, so no label has it. */
export const NO_LABEL_FILTER_ID = '$none';

/**
 * The filters that a saved view of the list keeps: all but the window's own pick of a workspace, an environment and a
 * worktree, which do not carry over to other windows.
 */
export interface ISessionsListFilterSnapshot {
	/** The keys of the filters set and whether each excludes its sessions, Show Only Scheduled among them. */
	readonly excluded: readonly (readonly [string, boolean])[];
	/** The labels whose sessions alone show, {@link NO_LABEL_FILTER_ID} among them. */
	readonly labels: readonly string[];
}

/**
 * The action id of a filter option, which is also the name of its context key. It names built-in harnesses,
 * environments and applications. Any other, such as a remote agent host or a worktree, is named by its kind and
 * `opaqueId`, a number the caller keeps for the option, so its id stays the same as the options change.
 */
export function getSessionFilterActionId(filter: SessionFilter, opaqueId: number): string {
	const ids = filter.kind === 'application' ? [filter.environment, filter.id] : filter.kind === 'worktree' ? [] : [filter.id];
	const names = filter.kind === 'application'
		? [getSessionsTelemetryEnvironmentId(filter.environment), getKnownSessionApplicationIdOrOther(filter.id)]
		: filter.kind === 'environment' ? [getSessionsTelemetryEnvironmentId(filter.id)] : ids;
	const named = filter.kind !== 'worktree' && names.every((name, i) => name === ids[i]);
	return ['sessionsViewPane.filter', filter.kind, ...names, ...named ? [] : [opaqueId]].join('.');
}

/**
 * Where `session` works, for the Worktrees filter: the worktree of its first folder, else that folder's working directory,
 * of the folder's repository. Quick chats and sessions without a folder have none, and no Worktrees filter hides them.
 */
export function getSessionWorktreeFilterFolder(session: Pick<ISession, 'workspace' | 'isQuickChat'>, reader?: IReader): ISessionWorktreeFolder | undefined {
	if (session.isQuickChat?.read(reader)) {
		return undefined;
	}
	const folder = session.workspace.read(reader)?.folders[0];
	return folder && getSessionWorktreeFolder(folder.gitRepository?.workTreeUri ?? folder.workingDirectory, folder.gitRepository?.uri);
}

/**
 * Whether a window's Sessions list lists quick chats, which have no workspace: always while the window is about all sessions
 * (it has no {@link IWorkspaceContextService.getWorkbenchScope scope}) or in the Agents mode, as the Agents window is, whose
 * folders follow the focused session, and otherwise only while it has no folder, following its folders, scope and mode as
 * they change.
 */
export function listsQuickChatsIn(workspaceContextService: IWorkspaceContextService): IObservable<boolean> {
	const foldersChanged = observableSignalFromEvent('workspaceFolders', workspaceContextService.onDidChangeWorkspaceFolders);
	const scopeChanged = observableSignalFromEvent('workbenchScope', workspaceContextService.onDidChangeWorkbenchScope);
	const modeChanged = observableSignalFromEvent('workbenchMode', workspaceContextService.onDidChangeWorkbenchMode);
	return derived(reader => {
		foldersChanged.read(reader);
		scopeChanged.read(reader);
		modeChanged.read(reader);
		return !workspaceContextService.getWorkbenchScope()
			|| workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents
			|| workspaceContextService.getWorkspace().folders.length === 0;
	});
}

/** The environment id of the sessions on this computer. */
export const LOCAL_SESSIONS_ENVIRONMENT = 'local';

/** Orders environments as the Environment filter lists them: this computer, the cloud, then remote hosts by name. */
export function compareSessionEnvironments(a: ISessionEnvironment, b: ISessionEnvironment): number {
	const rank = (id: string) => id === LOCAL_SESSIONS_ENVIRONMENT ? 0 : id === 'cloud' ? 1 : 2;
	return rank(a.id) - rank(b.id) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
}

/**
 * Sessions list state that Reset Filters returns to its default. Reset Filters
 * captures every such state before resetting it, so that undoing the reset
 * restores the list exactly as it was.
 */
export interface ISessionsListResettableState {
	/** Captures the current state and returns a function that restores it. */
	capture(): () => void;
	/** Returns the state to its default. */
	reset(): void;
}

export function getSessionEnvironments(environments: readonly ISessionEnvironment[]): ISessionEnvironment[] {
	const byId = new Map<string, ISessionEnvironment>([
		[LOCAL_SESSIONS_ENVIRONMENT, { id: LOCAL_SESSIONS_ENVIRONMENT, label: localize('environment.local', "This Computer") }],
		['cloud', { id: 'cloud', label: localize('environment.cloud', "Cloud") }],
	]);
	for (const environment of environments) {
		byId.set(environment.id, environment);
	}
	return [...byId.values()].sort(compareSessionEnvironments);
}

/** Sharing registrations of this computer are already represented by This Computer. */
export function getSessionFilterEnvironments(providers: readonly ISessionsProvider[], reader?: IReader): { environments: ISessionEnvironment[]; localEnvironmentIds: ReadonlySet<string> } {
	const environments: ISessionEnvironment[] = [];
	const localEnvironmentIds = new Set<string>();
	for (const provider of providers) {
		if (isAgentHostProvider(provider) && provider.localRegistration?.read(reader)) {
			localEnvironmentIds.add(provider.environment.id);
		} else {
			environments.push(provider.environment);
		}
	}
	return { environments, localEnvironmentIds };
}

/**
 * The filter options for the given sessions. Only sessions the list includes, as
 * decided by `isSessionListed`, contribute their creating applications.
 */
export function getSessionFilterOptions(sessions: readonly ISession[], environments: readonly ISessionEnvironment[], isSessionListed: (session: ISession, reader: IReader | undefined) => boolean, extUri: IExtUri, reader?: IReader): ISessionFilterOption[] {
	const options: ISessionFilterOption[] = [
		{ filter: { kind: 'harness', id: 'copilot' }, label: localize('harness.copilot', "Copilot"), group: '1_harnesses' },
		{ filter: { kind: 'harness', id: 'claude' }, label: localize('harness.claude', "Claude"), group: '1_harnesses' },
		{ filter: { kind: 'harness', id: 'codex' }, label: localize('harness.codex', "Codex"), group: '1_harnesses' },
	];
	const ordered = getSessionEnvironments(environments);
	for (const environment of ordered) {
		if (environment.isConnected?.read(reader) !== false) {
			options.push({ filter: { kind: 'environment', id: environment.id }, label: environment.label, group: '2_environments' });
		}
	}
	const vscodeApplication = getSessionApplication('vscode');
	for (const [index, environment] of ordered.entries()) {
		const applications = new Map<string, string>();
		for (const session of sessions) {
			if (session.environment === environment.id && isSessionListed(session, reader)) {
				const application = session.application.read(reader);
				if (application.id !== UNKNOWN_SESSION_APPLICATION_ID) {
					applications.set(application.id, application.label);
				}
			}
		}
		if (applications.size > 0 || environment.isConnected?.read(reader) !== false) {
			applications.set(vscodeApplication.id, vscodeApplication.label);
		}
		for (const [id, label] of [...applications].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
			options.push({
				filter: { kind: 'application', environment: environment.id, id },
				label: localize('application.environment', "{0} ({1})", label, environment.label),
				group: `3_applications_${String(index).padStart(6, '0')}`,
			});
		}
	}
	// The worktrees that listed sessions not archived work in, with their repository's own folder
	for (const option of getListedWorktreeOptions(sessions, isSessionListed, extUri, reader)) {
		options.push({ filter: { kind: 'worktree', id: option.key }, label: option.label, group: option.isRepository ? '4_worktrees_1_repository' : '4_worktrees_2_worktrees' });
	}
	return options;
}

/** `session` as the Worktrees filter picks one to open as the user picks its folder. */
export function getWorktreeFilterSession(session: ISession, extUri: IExtUri): IWorktreeFilterSession {
	const worktree = getSessionWorktreeFilterFolder(session);
	return {
		id: session.sessionId,
		worktree: worktree && getWorktreeFilterKey(worktree.folder, extUri),
		isArchived: session.isArchived.get(),
		time: (session.updatedAt.get() ?? session.createdAt).getTime(),
	};
}

/** The Worktrees filter's options: the folders that listed sessions not archived work in. */
function getListedWorktreeOptions(sessions: readonly ISession[], isSessionListed: (session: ISession, reader: IReader | undefined) => boolean, extUri: IExtUri, reader?: IReader) {
	return getWorktreeFilterOptions(sessions.filter(session => isSessionListed(session, reader) && !session.isArchived.read(reader)).map(session => getSessionWorktreeFilterFolder(session, reader)), extUri);
}

/** The keys of the folders the Worktrees filter offers for `sessions`: of those the list includes, not archived. */
export function getWorktreeFilterKeys(sessions: readonly ISession[], isSessionListed: (session: ISession, reader: IReader | undefined) => boolean, extUri: IExtUri, reader?: IReader): ReadonlySet<string> {
	return new Set(getListedWorktreeOptions(sessions, isSessionListed, extUri, reader).map(option => option.key));
}

/**
 * Opens a session of the worktree folder the user picks in the Worktrees filter, unless the shown session works in it already:
 * the one of it shown last, else its most recent session that is not archived. As a click in the list, it first asks
 * `canOpen`, such as whether its folder is trusted, and opens nothing where refused, or where a later pick or another change
 * of the filters came meanwhile.
 */
export class SessionsWorktreeOpener extends Disposable {

	private readonly _lastSessions = new WorktreeLastSessions();
	/** Increases with each pick and each change of the filters: an open asked for before does not apply. */
	private _generation = 0;

	constructor(
		private readonly _shown: IObservable<ISession | undefined>,
		private readonly _sessions: () => readonly ISession[],
		private readonly _canOpen: (session: ISession) => Promise<boolean>,
		private readonly _open: (session: ISession) => void,
		onDidChangeFilters: Event<void>,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
	) {
		super();
		this._register(onDidChangeFilters(() => this._generation++));
		this._register(autorun(reader => {
			// Also as the shown session's workspace becomes known or changes, which it can after it shows
			const shown = this._shown.read(reader);
			const folder = shown && getSessionWorktreeFilterFolder(shown, reader);
			if (shown && folder) {
				this._lastSessions.remember(getWorktreeFilterKey(folder.folder, this._uriIdentityService.extUri), shown.sessionId);
			}
		}));
	}

	async open(worktree: string): Promise<void> {
		const generation = ++this._generation;
		const shown = this._shown.get();
		const sessions = this._sessions();
		const extUri = this._uriIdentityService.extUri;
		const pick = getWorktreeSessionToOpen(worktree, shown && getWorktreeFilterSession(shown, extUri), sessions.map(session => getWorktreeFilterSession(session, extUri)), this._lastSessions.get(worktree));
		const session = pick && sessions.find(candidate => candidate.sessionId === pick.id);
		if (!session || !await this._canOpen(session) || generation !== this._generation || this._store.isDisposed) {
			return;
		}
		// Asked for that session only: where it no longer is one of the folder's to open, such as archived, removed or moved
		// meanwhile, it opens nothing rather than another that was not asked for
		const current = this._sessions().find(candidate => candidate.sessionId === session.sessionId);
		const now = current && getWorktreeFilterSession(current, extUri);
		if (now && now.worktree === worktree && !now.isArchived) {
			this._open(current);
		}
	}
}

export class SessionsListFilters extends Disposable implements ISessionsListResettableState {
	private static readonly STORAGE_KEY = 'sessionsListControl.filters';
	/** Stored per window, so that each window keeps its own workspace and environment pick. */
	private static readonly INBOX_SCOPE_STORAGE_KEY = 'sessionsListControl.inboxScope';
	private static readonly WORKTREE_STORAGE_KEY = 'sessionsListControl.worktree';
	/** The labels whose sessions alone show. */
	private static readonly LABELS_STORAGE_KEY = 'sessionsListControl.labelFilter';
	/** Retired: a filter that listed every automation run, now the `always` value of {@link SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING}. */
	private static readonly RETIRED_SHOW_AUTOMATION_RUNS_KEY = 'showAutomationRuns';
	/** The setting's value when moving the retired filter to it last failed; a different value later is the user's choice. */
	private static readonly SHOW_AUTOMATION_RUNS_MIGRATION_FAILED_AT_KEY = 'sessionsListControl.showAutomationRunsMigrationFailedAt';
	private static readonly SCHEDULED_ONLY_KEY = 'scheduledOnly';
	private readonly excluded: Map<string, boolean>;
	private readonly showAutomationRunsMigration = this._register(new MutableDisposable());
	private _inboxScope: IInboxScope = {};
	private _worktree: string | undefined;
	private readonly _labels: Set<string>;
	get inboxScope(): IInboxScope { return this._inboxScope; }
	get hasInboxScope(): boolean { return this._inboxScope.workspace !== undefined || this._inboxScope.environment !== undefined; }
	get hasInboxWorkspaceScope(): boolean { return !!this._inboxScope.workspace && this._inboxScope.workspace !== 'none'; }
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		this.excluded = this.readExcluded(logService);
		this._worktree = storageService.get(SessionsListFilters.WORKTREE_STORAGE_KEY, StorageScope.PROFILE) || undefined;
		this._labels = new Set(this.readLabels());
		this._inboxScope = this.readInboxScope(logService);
		// Earlier builds stored the pick for the whole profile: drop it rather than seed every window with one window's pick
		storageService.remove(SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, StorageScope.PROFILE);
		this._register(storageService.onDidChangeValue(StorageScope.WORKSPACE, SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, this._store)(e => {
			if (!e.external && !this.inboxScopeFixed) {
				const scope = this.readInboxScope(logService);
				if (JSON.stringify(scope) !== JSON.stringify(this._inboxScope)) {
					this._inboxScope = scope;
					this._onDidChange.fire();
				}
			}
		}));
		this.migrateShowAutomationRuns(configurationService, logService);
	}

	private readExcluded(logService: ILogService): Map<string, boolean> {
		const raw = this.storageService.get(SessionsListFilters.STORAGE_KEY, StorageScope.PROFILE);
		if (raw !== undefined) {
			try {
				const entries: unknown = JSON.parse(raw);
				if (!Array.isArray(entries) || !entries.every((entry): entry is [string, boolean] =>
					Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'boolean')) {
					throw new Error('Invalid session filter preferences.');
				}
				// Earlier builds stored hidden worktree folders here: those show all folders again
				return new Map(entries.filter(([key]) => !key.startsWith('["worktree",')));
			} catch (error) {
				logService.warn('Unable to restore session filter preferences.', error);
			}
		}
		return new Map();
	}

	private readLabels(): string[] {
		const raw = this.storageService.get(SessionsListFilters.LABELS_STORAGE_KEY, StorageScope.PROFILE);
		if (raw === undefined) {
			return [];
		}
		try {
			const labels: unknown = JSON.parse(raw);
			return isStringArray(labels) ? labels : [];
		} catch {
			return [];
		}
	}

	/**
	 * Reads the remembered filters again, such as from the profile the window switches to, without storing anything: what the
	 * list remembered in the previous profile stays there. A {@link setInboxScopeFixed fixed} inbox scope stays.
	 */
	reload(): void {
		const excluded = this.readExcluded(this.logService);
		this.excluded.clear();
		for (const [key, value] of excluded) {
			this.excluded.set(key, value);
		}
		this._worktree = this.storageService.get(SessionsListFilters.WORKTREE_STORAGE_KEY, StorageScope.PROFILE) || undefined;
		this._labels.clear();
		for (const label of this.readLabels()) {
			this._labels.add(label);
		}
		if (!this.inboxScopeFixed) {
			this._inboxScope = this.readInboxScope(this.logService);
		}
		this._onDidChange.fire();
	}

	/**
	 * The order in which the scope bar lists workspaces: by label.
	 * @internal Used only within this file, by the workspace options and the pick the list adds to them.
	 */
	static compareInboxWorkspaces(a: IInboxWorkspaceFilter, b: IInboxWorkspaceFilter): number {
		return a.label.localeCompare(b.label) || a.resource.localeCompare(b.resource) || a.environment.localeCompare(b.environment);
	}

	/** The workspace of a local `folder`, as the scope bar lists and picks it. */
	static toLocalInboxWorkspace(folder: URI): IInboxWorkspaceFilter {
		return { environment: LOCAL_SESSIONS_ENVIRONMENT, resource: getComparisonKey(folder), label: basename(folder), description: folder.path };
	}

	/** The {@link IInboxWorkspaceFilter.workspaceRow workspace row} of a local `.code-workspace` file, named `label`. */
	static toLocalInboxWorkspaceFile(workspaceFile: URI, label: string): IInboxWorkspaceFilter {
		return { environment: LOCAL_SESSIONS_ENVIRONMENT, resource: getComparisonKey(workspaceFile), label, description: workspaceFile.path, workspaceRow: true };
	}

	private static isSameWorkspace(a: Pick<IInboxWorkspaceFilter, 'environment' | 'resource' | 'workspaceRow'>, b: Pick<IInboxWorkspaceFilter, 'environment' | 'resource' | 'workspaceRow'>, extUri: IExtUri): boolean {
		return a.environment === b.environment && !!a.workspaceRow === !!b.workspaceRow && extUri.isEqual(URI.parse(a.resource), URI.parse(b.resource));
	}

	/**
	 * `scope` with `workspace` picked, keeping the picked environment unless the workspace is in another; `undefined` when it
	 * is picked already, except that a {@link IInboxWorkspaceFilter.workspaceRow workspace row} picked again under another
	 * label takes that label.
	 */
	private static pickInInboxScope(scope: IInboxScope, workspace: IInboxWorkspaceFilter | undefined, extUri: IExtUri): IInboxScope | undefined {
		const { environment, workspace: current } = scope;
		const keepsEnvironment = !workspace || !environment || environment.id === workspace.environment;
		const unchanged = workspace
			? !!current && current !== 'none' && SessionsListFilters.isSameWorkspace(current, workspace, extUri) && (!workspace.workspaceRow || current.label === workspace.label)
			: current === undefined;
		if (keepsEnvironment && unchanged) {
			return undefined;
		}
		return { environment: keepsEnvironment ? environment : undefined, workspace };
	}

	private readInboxScope(logService: ILogService): IInboxScope {
		return SessionsListFilters.readStoredInboxScope(this.storageService, logService);
	}

	private static readStoredInboxScope(storageService: IStorageService, logService: ILogService): IInboxScope {
		const scope = storageService.get(SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, StorageScope.WORKSPACE);
		if (scope !== undefined) {
			try {
				const value: unknown = JSON.parse(scope);
				if (!isInboxScope(value)) {
					throw new Error('Invalid Inbox scope.');
				}
				return value;
			} catch (error) {
				logService.warn('Unable to restore Inbox scope.', error);
			}
		}
		return {};
	}

	/** Moves the retired filter's choice to the setting it duplicated. It is kept for a later retry until the setting lists every run or the user changes it, so a retry never overwrites their choice. */
	private async migrateShowAutomationRuns(configurationService: IConfigurationService, logService: ILogService): Promise<void> {
		const show = this.excluded.get(SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY);
		if (show === undefined) {
			return;
		}
		const current = configurationService.getValue<AutomationSessionsListMode>(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING);
		const failedAt = this.storageService.get(SessionsListFilters.SHOW_AUTOMATION_RUNS_MIGRATION_FAILED_AT_KEY, StorageScope.PROFILE);
		if (!show || current === AutomationSessionsListMode.Always || (failedAt !== undefined && failedAt !== current)
			|| configurationService.inspect(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING).policyValue !== undefined) {
			this.retireShowAutomationRuns();
			return;
		}
		try {
			// Without a target, the value is written where it takes effect, such as over a workspace's value
			await configurationService.updateValue(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, AutomationSessionsListMode.Always);
		} catch (error) {
			logService.error('Unable to migrate the Show Automation Runs filter to its setting.', error);
		}
		if (this._store.isDisposed) {
			return;
		}
		// A write can fail without rejecting, such as for invalid settings, so check whether it took effect
		const written = configurationService.getValue<AutomationSessionsListMode>(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING);
		if (written === AutomationSessionsListMode.Always) {
			this.retireShowAutomationRuns();
			return;
		}
		this.storageService.store(SessionsListFilters.SHOW_AUTOMATION_RUNS_MIGRATION_FAILED_AT_KEY, written, StorageScope.PROFILE, StorageTarget.MACHINE);
		this.showAutomationRunsMigration.value = configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING)) {
				this.retireShowAutomationRuns();
			}
		});
	}

	private retireShowAutomationRuns(): void {
		this.showAutomationRunsMigration.clear();
		this.storageService.remove(SessionsListFilters.SHOW_AUTOMATION_RUNS_MIGRATION_FAILED_AT_KEY, StorageScope.PROFILE);
		if (this.excluded.delete(SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY)) {
			this.save();
		}
	}

	isExcluded(filter: SessionFilter): boolean {
		return this.excluded.get(sessionFilterKey(filter)) ?? this.isExcludedByDefault(filter);
	}

	isExcludedByDefault(filter: SessionFilter): boolean {
		return filter.kind === 'application' && (
			(filter.environment !== 'cloud' && filter.id !== 'vscode') ||
			(filter.environment === 'cloud' && (filter.id === 'slack' || filter.id === 'teams'))
		);
	}

	clearExclusion(filter: SessionFilter): void {
		if (this.excluded.delete(sessionFilterKey(filter))) {
			this.save();
		}
	}

	setExcluded(filter: SessionFilter, excluded: boolean): void {
		this.excluded.set(sessionFilterKey(filter), excluded);
		this.save();
	}

	/**
	 * The worktree folder, by its Worktrees filter key, whose sessions alone show: the selected one where `available`, the
	 * keys of the folders the Worktrees filter offers, has it, else none, so that the list never stays empty for a folder
	 * the filter no longer offers. All folders show where `undefined`.
	 */
	getSelectedWorktree(available: ReadonlySet<string>): string | undefined {
		return this._worktree !== undefined && available.has(this._worktree) ? this._worktree : undefined;
	}

	/** Shows the sessions of the worktree folder `worktree` alone, or of all folders where `undefined`. */
	setSelectedWorktree(worktree: string | undefined): void {
		this._worktree = worktree;
		this.save();
	}

	/**
	 * The labels whose sessions alone show: those selected of `available`, the ids of the labels that exist, and
	 * {@link NO_LABEL_FILTER_ID}, so that a label deleted since does not narrow the list. All sessions show where empty.
	 */
	getSelectedLabels(available: ReadonlySet<string>): ReadonlySet<string> {
		return new Set([...this._labels].filter(labelId => labelId === NO_LABEL_FILTER_ID || available.has(labelId)));
	}

	/** Shows the sessions of the label `labelId` (or of {@link NO_LABEL_FILTER_ID}) too, or no longer. */
	setLabelSelected(labelId: string, selected: boolean): void {
		if (selected) {
			this._labels.add(labelId);
		} else {
			this._labels.delete(labelId);
		}
		this.save();
	}

	/** The filters that a saved view of the list keeps, in a stable order. */
	getSnapshot(): ISessionsListFilterSnapshot {
		return {
			excluded: [...this.excluded]
				.filter(([key]) => key !== SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY)
				.sort(([a], [b]) => a.localeCompare(b)),
			labels: [...this._labels].sort(),
		};
	}

	/** Sets the filters a saved view keeps, keeping the window's own pick of a workspace, an environment and a worktree. */
	applySnapshot(snapshot: ISessionsListFilterSnapshot): void {
		// A pending migration of the retired filter is not part of a view
		const retired = this.excluded.get(SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY);
		this.excluded.clear();
		if (retired !== undefined) {
			this.excluded.set(SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY, retired);
		}
		for (const [key, excluded] of snapshot.excluded) {
			if (key !== SessionsListFilters.RETIRED_SHOW_AUTOMATION_RUNS_KEY) {
				this.excluded.set(key, excluded);
			}
		}
		this._labels.clear();
		for (const labelId of snapshot.labels) {
			this._labels.add(labelId);
		}
		this.save();
	}

	/** Shows the sessions of every label, and without one. */
	clearSelectedLabels(): void {
		if (this._labels.size > 0) {
			this._labels.clear();
			this.save();
		}
	}

	/**
	 * Whether a session with the labels `labelIds` shows: any of them is selected, or it has none while
	 * {@link NO_LABEL_FILTER_ID} is. `available` are the ids of the labels that exist ({@link getSelectedLabels}).
	 */
	matchesLabels(labelIds: readonly string[], available: ReadonlySet<string>): boolean {
		const selected = this.getSelectedLabels(available);
		if (selected.size === 0) {
			return true;
		}
		return labelIds.length === 0 ? selected.has(NO_LABEL_FILTER_ID) : labelIds.some(labelId => selected.has(labelId));
	}

	isScheduledOnly(): boolean {
		return this.excluded.get(SessionsListFilters.SCHEDULED_ONLY_KEY) ?? false;
	}

	setScheduledOnly(scheduledOnly: boolean): void {
		this.excluded.set(SessionsListFilters.SCHEDULED_ONLY_KEY, scheduledOnly);
		this.save();
	}

	/** Picks `workspace`, unless the pick is {@link setInboxScopeFixed fixed}: nothing widens a window scoped to its own workspace. */
	setInboxWorkspace(workspace: IInboxScope['workspace']): void {
		if (this.inboxScopeFixed) {
			return;
		}
		this._inboxScope = { ...this._inboxScope, workspace };
		this.save();
	}

	/**
	 * Picks `workspace` as the user would in the scope bar, keeping the picked environment unless the workspace is in another.
	 * `undefined` picks All Workspaces. Does nothing when `workspace` is already picked in a matching environment, except that
	 * a {@link IInboxWorkspaceFilter.workspaceRow workspace row} picked again under another label takes that label.
	 */
	pickInboxWorkspace(workspace: IInboxWorkspaceFilter | undefined): void {
		const scope = SessionsListFilters.pickInInboxScope(this._inboxScope, workspace, this.uriIdentityService.extUri);
		if (scope) {
			this._inboxScope = scope;
			this.save();
		}
	}

	setInboxEnvironment(environment: IInboxScope['environment']): boolean {
		const workspace = this._inboxScope.workspace;
		const resetWorkspace = !!environment && !!workspace && workspace !== 'none' && workspace.environment !== environment.id;
		// A fixed pick keeps its workspace: an environment that would reset it to All Workspaces is not picked
		if (resetWorkspace && this.inboxScopeFixed) {
			return false;
		}
		this._inboxScope = { environment, workspace: resetWorkspace ? undefined : workspace };
		this.save();
		return resetWorkspace;
	}

	/**
	 * Whether `session` is in the picked environment and workspace. A {@link IInboxWorkspaceFilter.workspaceRow workspace row}
	 * matches the sessions created in its file, also under a name the file had before, as `workspaces` knows it. A
	 * {@link setInboxScopeFixed fixed} pick, the window's own workspace, also matches the chats without a workspace, and as a
	 * folder no session created in a workspace file.
	 */
	matchesInboxScope(session: ISession, reader?: IReader, workspaces?: Pick<ISessionWorkspacesService, 'getWorkspace'>): boolean {
		const { environment, workspace } = this._inboxScope;
		if (environment && session.environment !== environment.id) {
			return false;
		}
		if (workspace === 'none') {
			return session.isQuickChat?.read(reader) === true;
		}
		// A fixed pick is the window's own workspace, whose Chats section lists the chats without a workspace in its environment
		if (workspace && this.inboxScopeFixed && session.isQuickChat?.read(reader) === true) {
			return session.environment === workspace.environment;
		}
		if (workspace?.workspaceRow) {
			const workspaceFile = session.workspace.read(reader)?.workspaceConfig?.uri;
			const resolve = (uri: URI) => workspaces?.getWorkspace(uri)?.uri ?? uri;
			return !!workspaceFile && session.environment === workspace.environment
				&& this.uriIdentityService.extUri.isEqual(resolve(workspaceFile), resolve(URI.parse(workspace.resource)));
		}
		if (workspace) {
			// A fixed pick is the window's own folder, which has no session of a workspace file, also one that includes the folder
			if (this.inboxScopeFixed && matchesWindowWorkspaceFile(undefined, session.workspace.read(reader)?.workspaceConfig?.uri, this.uriIdentityService.extUri) === false) {
				return false;
			}
			const candidate = getInboxWorkspaceFilter(session, reader);
			return !!candidate && this.isSameInboxWorkspace(candidate, workspace);
		}
		return true;
	}

	isSameInboxWorkspace(a: Pick<IInboxWorkspaceFilter, 'environment' | 'resource' | 'workspaceRow'>, b: Pick<IInboxWorkspaceFilter, 'environment' | 'resource' | 'workspaceRow'>): boolean {
		return SessionsListFilters.isSameWorkspace(a, b, this.uriIdentityService.extUri);
	}

	getInboxWorkspaceLabel(workspace: IInboxWorkspaceFilter, options: readonly IInboxWorkspaceFilter[], environmentAvailable: boolean): string | undefined {
		return options.find(option => this.isSameInboxWorkspace(option, workspace))?.label ?? (environmentAvailable ? workspace.label : undefined);
	}

	/**
	 * The workspaces the scope bar offers: the `options` of the listed sessions ({@link getInboxWorkspaceOptions}), and the
	 * `windowWorkspaces` in `environment` that have no sessions yet, sorted by label.
	 */
	withWindowWorkspaces(options: readonly IInboxWorkspaceFilter[], windowWorkspaces: readonly IInboxWorkspaceFilter[], environment: string | undefined): IInboxWorkspaceFilter[] {
		const added = windowWorkspaces.filter(workspace => (environment === undefined || workspace.environment === environment)
			&& !options.some(option => this.isSameInboxWorkspace(option, workspace)));
		return added.length
			? [...options, ...added].sort(SessionsListFilters.compareInboxWorkspaces)
			: [...options];
	}

	/**
	 * Whether the list shows `session`. `availableWorktrees` are the keys of the folders the Worktrees filter offers
	 * ({@link getWorktreeFilterKeys}): the selected one applies only where it is one of them.
	 */
	matches(session: Pick<ISession, 'harness' | 'environment' | 'application'> & Partial<Pick<ISession, 'workspace' | 'isQuickChat'>>, inbox = false, availableWorktrees: ReadonlySet<string> = new Set()): boolean {
		const application = session.application.get();
		const selectedWorktree = this.getSelectedWorktree(availableWorktrees);
		const worktree = selectedWorktree !== undefined && session.workspace && getSessionWorktreeFilterFolder({ workspace: session.workspace, isQuickChat: session.isQuickChat });
		return !this.isExcluded({ kind: 'harness', id: session.harness })
			&& (!worktree || getWorktreeFilterKey(worktree.folder, this.uriIdentityService.extUri) === selectedWorktree)
			&& (inbox || !this.isExcluded({ kind: 'environment', id: session.environment }))
			&& (application.id === UNKNOWN_SESSION_APPLICATION_ID
				|| !this.isExcluded({ kind: 'application', environment: session.environment, id: application.id }));
	}

	capture(): () => void {
		const excluded = [...this.excluded];
		const inboxScope = this._inboxScope;
		const inboxScopeFixed = this.inboxScopeFixed;
		const storedInboxScope = this.storageService.get(SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, StorageScope.WORKSPACE);
		const worktree = this._worktree;
		const labels = [...this._labels];
		return () => {
			if (this.inboxScopeFixed) {
				this.storeInboxScope(storedInboxScope);
			} else if (inboxScopeFixed) {
				// Captured while fixed: the user's pick was the stored one, not the fixed pick
				this.storeInboxScope(storedInboxScope);
				this._inboxScope = this.readInboxScope(this.logService);
			} else {
				this._inboxScope = inboxScope;
			}
			this._worktree = worktree;
			this._labels.clear();
			for (const label of labels) {
				this._labels.add(label);
			}
			this.excluded.clear();
			for (const [key, value] of excluded) {
				this.excluded.set(key, value);
			}
			this.save();
		};
	}

	private inboxScopeFixed = false;

	/**
	 * Fixes the picked inbox scope while the user can't change it, so that resetting it, undoing a reset, or reading the
	 * filters again, such as of another profile, keeps it.
	 */
	setInboxScopeFixed(fixed: boolean): void {
		if (this.inboxScopeFixed === fixed) {
			return;
		}
		this.inboxScopeFixed = fixed;

		// While fixed, the list ignored what was stored: pick up the stored scope again
		if (!fixed) {
			const scope = this.readInboxScope(this.logService);
			if (JSON.stringify(scope) !== JSON.stringify(this._inboxScope)) {
				this._inboxScope = scope;
				this._onDidChange.fire();
			}
		}
	}

	/**
	 * Returns every filter to its default, keeping a {@link setInboxScopeFixed fixed} inbox scope. The user's pick, which comes
	 * back once the inbox scope is no longer fixed, is reset too.
	 */
	reset(): void {
		this.excluded.clear();
		if (!this.inboxScopeFixed) {
			this._inboxScope = {};
		} else {
			this.storeInboxScope(undefined);
		}
		this._worktree = undefined;
		this._labels.clear();
		this.save();
	}

	private save(): void {
		// A fixed pick is not the user's: the stored pick stays theirs, to come back once the pick is no longer fixed
		if (!this.inboxScopeFixed) {
			this.storeInboxScope(this.hasInboxScope ? JSON.stringify(this._inboxScope) : undefined);
		}
		if (this._worktree === undefined) {
			this.storageService.remove(SessionsListFilters.WORKTREE_STORAGE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SessionsListFilters.WORKTREE_STORAGE_KEY, this._worktree, StorageScope.PROFILE, StorageTarget.USER);
		}
		if (this._labels.size === 0) {
			this.storageService.remove(SessionsListFilters.LABELS_STORAGE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SessionsListFilters.LABELS_STORAGE_KEY, JSON.stringify([...this._labels]), StorageScope.PROFILE, StorageTarget.USER);
		}
		if (this.excluded.size === 0) {
			this.storageService.remove(SessionsListFilters.STORAGE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SessionsListFilters.STORAGE_KEY, JSON.stringify([...this.excluded]), StorageScope.PROFILE, StorageTarget.USER);
		}
		this._onDidChange.fire();
	}

	private storeInboxScope(value: string | undefined): void {
		SessionsListFilters.storeInboxScope(this.storageService, value);
	}

	private static storeInboxScope(storageService: IStorageService, value: string | undefined): void {
		if (value === undefined) {
			storageService.remove(SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, StorageScope.WORKSPACE);
		} else {
			storageService.store(SessionsListFilters.INBOX_SCOPE_STORAGE_KEY, value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}
}
