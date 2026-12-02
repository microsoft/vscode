/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../base/browser/window.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../base/common/lifecycle.js';
import { runOnChange } from '../../base/common/observable.js';
import { URI } from '../../base/common/uri.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { parseAgentsWebSessionLink } from '../../workbench/contrib/sessions/common/agentsWebLink.js';
import { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';

/**
 * Opens the session the page was opened for, such as from Open on > Web in a desktop window, as soon as its provider
 * lists it. Cloud tasks are listed after sign-in, so this waits for them, unless the user navigates elsewhere first.
 */
export class OpenSessionFromPageUrlContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.openSessionFromPageUrl';

	private readonly _pending = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
	) {
		super();
		const resource = parseAgentsWebSessionLink(mainWindow.location.search);
		if (resource && !this._tryOpen(resource)) {
			const store = this._pending.value = new DisposableStore();
			store.add(this._sessionsManagementService.onDidChangeSessions(() => {
				if (this._tryOpen(resource)) {
					this._pending.clear();
				}
			}));
			store.add(runOnChange(this._sessionsService.navigationRequest, () => this._pending.clear()));
		}
	}

	private _tryOpen(resource: URI): boolean {
		if (!this._sessionsManagementService.getSession(resource)) {
			return false;
		}
		this._sessionsService.openSession(resource, { source: 'link' }).catch(onUnexpectedError);
		return true;
	}
}

registerWorkbenchContribution2(OpenSessionFromPageUrlContribution.ID, OpenSessionFromPageUrlContribution, WorkbenchPhase.AfterRestored);
