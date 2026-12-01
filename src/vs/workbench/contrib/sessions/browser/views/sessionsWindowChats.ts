/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable, ISettableObservable, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/** The resources of the sessions a window started, the latest last; stored with the window. */
const STARTED_STORAGE_KEY = 'sessions.windowStartedSessions';
const SHOW_ALL_STORAGE_KEY = 'sessions.windowShowAllChats';
/** How many sessions a window remembers. */
const MAX_STARTED = 500;

/** What the sessions list shows of the chats without a workspace in a window that has chats of its own: see {@link SessionsWindowChats}. */
export interface IWindowChatsState {
	/** Whether the list shows the chats of all windows, rather than those the window started. */
	readonly showingAll: boolean;
	/** Whether the window started `session`. */
	readonly isOwn: (session: ISession) => boolean;
}

/**
 * What the sessions list of an editor window in Agents mode shows of the chats without a workspace: by default only those
 * the window started, which {@link SessionsWindowChatsContribution} remembers with the window across reloads, or those of
 * all windows. Both are remembered per window.
 */
export class SessionsWindowChats extends Disposable {

	private readonly _showingAll: ISettableObservable<boolean>;

	/**
	 * In an editor window in Agents mode, what its sessions list shows of the chats without a workspace; `undefined`
	 * elsewhere, such as outside the mode or in the Agents window, which list all chats.
	 */
	readonly state: IObservable<IWindowChatsState | undefined>;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		super();
		const storageListener = this._register(new DisposableStore());
		this._showingAll = observableValue(this, storageService.getBoolean(SHOW_ALL_STORAGE_KEY, StorageScope.WORKSPACE, false));
		this._register(storageService.onDidChangeValue(StorageScope.WORKSPACE, SHOW_ALL_STORAGE_KEY, storageListener)(() =>
			this._showingAll.set(storageService.getBoolean(SHOW_ALL_STORAGE_KEY, StorageScope.WORKSPACE, false), undefined)));
		const startedChanged = observableSignalFromEvent(this, storageService.onDidChangeValue(StorageScope.WORKSPACE, STARTED_STORAGE_KEY, storageListener));
		const started = derived(this, reader => {
			startedChanged.read(reader);
			return new Set(SessionsWindowChats.readStarted(storageService));
		});
		const agentsModeChanged = observableSignalFromEvent(this, agentsModeService.onDidChange);
		this.state = derived(this, reader => {
			agentsModeChanged.read(reader);
			if (!agentsModeService.isActive) {
				return undefined;
			}
			const own = started.read(reader);
			return { showingAll: this._showingAll.read(reader), isOwn: session => own.has(session.resource.toString()) };
		});
	}

	/** The resources of the sessions the window started, as {@link SessionsWindowChatsContribution} remembers them. */
	static readStarted(storageService: IStorageService): string[] {
		try {
			const value: unknown = JSON.parse(storageService.get(STARTED_STORAGE_KEY, StorageScope.WORKSPACE, '[]'));
			return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
		} catch {
			return [];
		}
	}

	/** Switches the window's list between the chats of all windows and those the window started; remembered with the window. */
	setShowingAll(showingAll: boolean): void {
		this.storageService.store(SHOW_ALL_STORAGE_KEY, showingAll, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this._showingAll.set(showingAll, undefined);
	}
}

/**
 * Remembers with the window the sessions an editor window starts in Agents mode, also while it shows no sessions list:
 * what {@link SessionsWindowChats} reads.
 */
export class SessionsWindowChatsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsWindowChats';

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
	) {
		super();
		this._register(sessionsManagementService.onDidStartSession(session => {
			if (agentsModeService.isActive) {
				const key = session.resource.toString();
				this.updateStarted(keys => [...keys.filter(k => k !== key), key]);
			}
		}));
		// A draft that becomes a committed session stays the window's under its new resource
		this._register(sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			const fromKey = from.resource.toString(), toKey = to.resource.toString();
			this.updateStarted(keys => keys.includes(fromKey) ? [...keys.filter(k => k !== fromKey && k !== toKey), toKey] : keys);
		}));
		this._register(sessionsManagementService.onDidDeleteSession(session => {
			const key = session.resource.toString();
			this.updateStarted(keys => keys.filter(k => k !== key));
		}));
	}

	private updateStarted(update: (keys: readonly string[]) => readonly string[]): void {
		const keys = SessionsWindowChats.readStarted(this.storageService);
		const updated = update(keys).slice(-MAX_STARTED);
		if (updated.length !== keys.length || updated.some((key, index) => key !== keys[index])) {
			this.storageService.store(STARTED_STORAGE_KEY, JSON.stringify(updated), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}
}
