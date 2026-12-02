/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ISessionWorkspaceConfig } from '../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../common/sessionWorkspaces.js';

/**
 * Gives the sessions that were created in an editor window's workspace a workspace of the Agents window, so that they are
 * listed there as the sessions of a workspace rather than with those of a folder: the workspace that opening the Agents
 * window from that editor window selects (see {@link ISessionWorkspacesService.adoptWorkspace}). It does so as the
 * sessions are listed, also for those that are created while the Agents window is open. Sessions that are archived get
 * none, nor those of a workspace the user removed.
 */
export class SessionWorkspaceAdoptionContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionWorkspaceAdoption';

	/** The workspace files being adopted, by comparison key. */
	private readonly pending = new Set<string>();
	/** The workspace files that could not be adopted, by comparison key: they are not tried again in this window. */
	private readonly failed = new Set<string>();
	/** The workspace files that got no workspace with the managed workspaces as they are, by comparison key. */
	private declined: { readonly managed: readonly IRecentSessionWorkspace[]; readonly keys: Set<string> } | undefined;

	constructor(
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const extUri = this.uriIdentityService.extUri;
		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);
		this._register(autorun(reader => {
			if (!this.sessionWorkspacesService.enabled.read(reader)) {
				return;
			}
			sessionsChanged.read(reader);
			const managed = this.sessionWorkspacesService.managedWorkspaces.read(reader);
			const isManaged = (workspaceFile: URI) => managed.some(workspace => extUri.isEqual(workspace.uri, workspaceFile) || workspace.previousUris?.some(previous => extUri.isEqual(previous, workspaceFile)));
			for (const session of sessionsManagementService.getSessions()) {
				if (session.isArchived.read(reader)) {
					continue;
				}
				const config = session.workspace.read(reader)?.workspaceConfig;
				// A workspace file on another computer is none the window can have
				if (config && config.uri.scheme === Schemas.file && !isManaged(config.uri)) {
					this.adopt(config, managed);
				}
			}
		}));
	}

	private adopt(config: ISessionWorkspaceConfig, managed: readonly IRecentSessionWorkspace[]): void {
		const key = this.uriIdentityService.extUri.getComparisonKey(config.uri);
		// What got no workspace gets none until the workspaces change, such as by one of its folders being added
		if (this.declined?.managed !== managed) {
			this.declined = { managed, keys: new Set() };
		}
		const declined = this.declined;
		if (this.pending.has(key) || this.failed.has(key) || declined.keys.has(key)) {
			return;
		}
		this.pending.add(key);
		this.sessionWorkspacesService.adoptWorkspace(config.uri, config.folders).then(workspace => {
			if (!workspace) {
				declined.keys.add(key);
			}
		}, error => {
			// Such as a workspace file that was deleted since: its sessions stay listed as they are
			this.failed.add(key);
			this.logService.trace('[SessionWorkspaces] Could not add the workspace that a session was created in', error);
		}).finally(() => this.pending.delete(key));
	}
}

registerWorkbenchContribution2(SessionWorkspaceAdoptionContribution.ID, SessionWorkspaceAdoptionContribution, WorkbenchPhase.AfterRestored);
