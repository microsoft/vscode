/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { registerSessionTitleProvider } from '../../../chat/browser/chatSessionTitleResolution.js';
import { ISessionTitleCandidate } from '../../../chat/browser/widget/input/editor/sessionTitleMatcher.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

let instances = 0;

/**
 * Registers the Agents window's open and closed sessions as `#session:<title>`
 * resolution candidates for its composers, so a fully typed title resolves to
 * the session resource the `#session:` completion would have attached. Kept in
 * a file of its own, separate from the `#session:` completion picker, so both
 * surfaces can land independently. Candidates deduplicate by resource, so
 * several composers registering the same sessions is harmless.
 */
export class SessionsWindowTitleProvider extends Disposable {

	constructor(
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
	) {
		super();
		const handle = `sessionsWindow.${instances++}`;
		this._register(registerSessionTitleProvider(handle, {
			getSessionTitleCandidates: async (): Promise<ISessionTitleCandidate[]> =>
				sessionsManagementService.getSessions()
					.map(session => ({
						// One line, so a stored title stays comparable with the typed token.
						title: session.title.get().replace(/\s+/g, ' ').trim(),
						resource: session.resource,
					}))
		}));
	}
}
