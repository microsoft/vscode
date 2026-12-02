/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { isEmptyWorkspaceIdentifier } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/** The resources of the sessions a window started, the latest last; stored with the window. */
const STARTED_STORAGE_KEY = 'sessions.windowStartedSessions';
/** How many sessions a window remembers. */
const MAX_STARTED = 500;

/** Which chats without a workspace a window's sessions list shows: see {@link SessionsWindowChats}. */
export interface IWindowChatsState {
	/** Whether the window started `session`. */
	readonly isOwn: (session: ISession) => boolean;
}

/**
 * Which chats without a workspace the sessions list of a folder or workspace window in Agents mode shows: only those the
 * window started, which {@link SessionsWindowChatsContribution} remembers with the window across reloads.
 */
export class SessionsWindowChats extends Disposable {

	/**
	 * In a folder or workspace window in Agents mode, which chats without a workspace its sessions list shows; `undefined`
	 * elsewhere, such as in an empty window, outside the mode or in the Agents window, which list all chats.
	 */
	readonly state: IObservable<IWindowChatsState | undefined>;

	constructor(
		@IStorageService storageService: IStorageService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		super();
		const storageListener = this._register(new DisposableStore());
		const startedChanged = observableSignalFromEvent(this, storageService.onDidChangeValue(StorageScope.WORKSPACE, STARTED_STORAGE_KEY, storageListener));
		const started = derived(this, reader => {
			startedChanged.read(reader);
			return new Set(SessionsWindowChats.readStarted(storageService));
		});
		const agentsModeChanged = observableSignalFromEvent(this, agentsModeService.onDidChange);
		this.state = derived(this, reader => {
			agentsModeChanged.read(reader);
			if (!SessionsWindowChats.listsOwnChats(agentsModeService)) {
				return undefined;
			}
			const own = started.read(reader);
			return { isOwn: session => own.has(session.resource.toString()) };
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

	/** Whether the window lists only its own chats without a workspace: a folder or workspace window in Agents mode. */
	static listsOwnChats(agentsModeService: IAgentsModeService): boolean {
		return agentsModeService.isActive && !isEmptyWorkspaceIdentifier(agentsModeService.getWindowWorkspace());
	}
}

/**
 * Remembers with the window the sessions a folder or workspace window starts in Agents mode, also while it shows no
 * sessions list: what {@link SessionsWindowChats} reads. An empty window lists all chats, so it remembers none.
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
			if (SessionsWindowChats.listsOwnChats(agentsModeService)) {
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
