/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/arrays.js';
import { parse } from '../../../../base/common/json.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService, WorkbenchMode } from '../../../../platform/workspace/common/workspace.js';
import { getAgentsModeWindowWorkspaceFile, IAgentsModeService } from '../../../services/agentsMode/common/agentsMode.js';
import { ISession } from '../../../services/sessions/common/session.js';
import { ISessionGroupsService } from './sessionGroupsService.js';

/** The top-level property of a `.code-workspace` file that scopes the Sessions list of its window. */
export const SESSIONS_WINDOW_SCOPE_PROPERTY = 'agents';

/**
 * What the Sessions list of a window shows, as its workspace file records it: the sessions with any of the labels, or in
 * any of the custom groups or their subgroups. A session started in the window gets the labels and joins the first group.
 */
export interface ISessionsWindowScope {
	readonly labels: readonly string[];
	readonly groups: readonly string[];
}

export const ISessionsWindowScopeService = createDecorator<ISessionsWindowScopeService>('sessionsWindowScopeService');

export interface ISessionsWindowScopeService {
	readonly _serviceBrand: undefined;

	/** The scope the window's own workspace file records, `undefined` when it records none. */
	readonly scope: IObservable<ISessionsWindowScope | undefined>;
}

/** Reads the scope of a workspace file's contents, `undefined` when it has none. */
export function parseSessionsWindowScope(contents: string): ISessionsWindowScope | undefined {
	const value = parse(contents)?.[SESSIONS_WINDOW_SCOPE_PROPERTY];
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const strings = (items: unknown) => Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string') : [];
	const scope = { labels: strings(value.labels), groups: strings(value.groups) };
	return scope.labels.length > 0 || scope.groups.length > 0 ? scope : undefined;
}

/** Whether `session` is in `scope`: it has one of its labels, as `labelIds` lists its own and its workspace's, or is in one of its groups. */
export function matchesSessionsWindowScope(scope: ISessionsWindowScope, session: ISession, labelIds: readonly string[], groupsService: ISessionGroupsService): boolean {
	if (labelIds.some(labelId => scope.labels.includes(labelId))) {
		return true;
	}
	const visited = new Set<string>();
	for (let groupId = groupsService.getGroupOfSession(session.sessionId); groupId && !visited.has(groupId); groupId = groupsService.getGroup(groupId)?.parentId) {
		if (scope.groups.includes(groupId)) {
			return true;
		}
		visited.add(groupId);
	}
	return false;
}

export class SessionsWindowScopeService extends Disposable implements ISessionsWindowScopeService {

	declare readonly _serviceBrand: undefined;

	private readonly _scope = observableValue<ISessionsWindowScope | undefined>(this, undefined);
	readonly scope: IObservable<ISessionsWindowScope | undefined> = this._scope;

	private readonly watcher = this._register(new MutableDisposable());
	private workspaceFile: URI | undefined;
	private readSequence = 0;

	constructor(
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this._register(workspaceContextService.onDidChangeWorkbenchState(() => this.updateWorkspaceFile()));
		this._register(agentsModeService.onDidChange(() => this.updateWorkspaceFile()));
		this.updateWorkspaceFile();
	}

	/** The window's own workspace file: in Agents mode the window shows other folders, but keeps its own workspace identity. */
	private getWorkspaceFile(): URI | undefined {
		if (this.workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents && this.agentsModeService.isSupported) {
			return getAgentsModeWindowWorkspaceFile(this.agentsModeService);
		}
		return this.workspaceContextService.getWorkspace().configuration ?? undefined;
	}

	private updateWorkspaceFile(): void {
		const workspaceFile = this.getWorkspaceFile();
		if (workspaceFile?.toString() === this.workspaceFile?.toString()) {
			return;
		}
		this.workspaceFile = workspaceFile;
		this.watcher.clear();
		if (!workspaceFile) {
			this.setScope(undefined);
			return;
		}
		const store = new DisposableStore();
		const watcher = store.add(this.fileService.createWatcher(workspaceFile, { recursive: false, excludes: [] }));
		store.add(watcher.onDidChange(() => this.read(workspaceFile)));
		this.watcher.value = store;
		this.read(workspaceFile);
	}

	private async read(workspaceFile: URI): Promise<void> {
		const sequence = ++this.readSequence;
		let scope: ISessionsWindowScope | undefined;
		try {
			scope = parseSessionsWindowScope((await this.fileService.readFile(workspaceFile)).value.toString());
		} catch {
			scope = undefined;
		}
		if (sequence === this.readSequence && workspaceFile === this.workspaceFile) {
			this.setScope(scope);
		}
	}

	private setScope(scope: ISessionsWindowScope | undefined): void {
		const current = this._scope.get();
		if (current === scope || (current && scope && equals(current.labels, scope.labels) && equals(current.groups, scope.groups))) {
			return;
		}
		this._scope.set(scope, undefined);
	}
}
