/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../base/browser/window.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../base/common/lifecycle.js';
import { derived, runOnChange } from '../../base/common/observable.js';
import { URI } from '../../base/common/uri.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { parseAgentsWebSessionLink } from '../../workbench/contrib/sessions/common/agentsWebLink.js';
import { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';

/**
 * Opens the session with the given resource as soon as its provider lists it, also when it is archived or older than
 * the sessions providers list, unless the user navigates first. Returns what waits for the session to be listed.
 */
export function openSessionWhenListed(resource: URI, sessionsManagementService: ISessionsManagementService, sessionsService: ISessionsService): IDisposable {
	// The user may have navigated before this ran.
	if (sessionsService.navigationRequest.get()) {
		return Disposable.None;
	}
	const tryOpen = () => {
		if (!sessionsManagementService.getSession(resource)) {
			return false;
		}
		sessionsService.openSession(resource, { source: 'link' }).catch(onUnexpectedError);
		return true;
	};
	if (tryOpen()) {
		return Disposable.None;
	}
	const pending = new DisposableStore();
	// Providers list archived sessions only on request.
	pending.add(sessionsManagementService.acquireArchivedSessionItems());
	// Providers list only their newest sessions, and look up others as they are opened: now, and again once they listed
	// those of the account, such as after signing in.
	const lookUp = () => sessionsManagementService.resolveSessionResource(resource, 'open').then(() => {
		if (!pending.isDisposed && tryOpen()) {
			pending.dispose();
		}
	}, onUnexpectedError);
	void lookUp();
	const listed = derived(reader => sessionsManagementService.archivedSessionItems.read(reader).state === 'loaded');
	pending.add(runOnChange(listed, isListed => {
		if (isListed) {
			void lookUp();
		}
	}));
	pending.add(sessionsManagementService.onDidChangeSessions(() => {
		if (tryOpen()) {
			pending.dispose();
		}
	}));
	pending.add(runOnChange(sessionsService.navigationRequest, () => pending.dispose()));
	return pending;
}

/**
 * Opens the session the page was opened for, such as from Continue on > Web in a desktop window. Cloud tasks are listed
 * after sign-in, and the sessions of a GitHub environment once the page is connected to it, so this waits for them.
 */
export class OpenSessionFromPageUrlContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.openSessionFromPageUrl';

	private readonly _pending = this._register(new MutableDisposable());

	constructor(
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionsService sessionsService: ISessionsService,
	) {
		super();
		const resource = parseAgentsWebSessionLink(mainWindow.location.search);
		if (resource) {
			this._pending.value = openSessionWhenListed(resource, sessionsManagementService, sessionsService);
		}
	}
}

registerWorkbenchContribution2(OpenSessionFromPageUrlContribution.ID, OpenSessionFromPageUrlContribution, WorkbenchPhase.AfterRestored);
