/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { observableValue } from '../../../base/common/observable.js';
import { isEqual } from '../../../base/common/resources.js';
import { upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { cloudSandboxTaskResource } from '../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { ISessionNavigationRequest, ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISession } from '../../../workbench/services/sessions/common/session.js';
import { openSessionWhenListed } from '../../browser/openSessionFromPageUrl.contribution.js';

suite('Open session from page URL', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** Runs a scenario and returns what the user would see happen, in order. */
	function run(scenario: { listed?: boolean; navigatedBefore?: boolean; navigatesWhileWaiting?: boolean }): string[] {
		const store = disposables.add(new DisposableStore());
		const resource = cloudSandboxTaskResource('task-1');
		const log: string[] = [];
		let listed = !!scenario.listed;
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			getSession: candidate => listed && isEqual(candidate, resource) ? upcastPartial<ISession>({ resource }) : undefined,
			acquireArchivedSessionItems: () => {
				log.push('request archived sessions');
				return toDisposable(() => log.push('release archived sessions'));
			},
			onDidChangeSessions: onDidChangeSessions.event,
		});
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', scenario.navigatedBefore ? { token: CancellationToken.None } : undefined);
		const navigate = (to: string) => {
			log.push(`open ${to}`);
			navigationRequest.set({ token: CancellationToken.None }, undefined);
		};
		const sessionsService = upcastPartial<ISessionsService>({
			navigationRequest,
			openSession: async opened => navigate(opened.toString()),
		});

		store.add(openSessionWhenListed(resource, sessionsManagementService, sessionsService));
		if (scenario.navigatesWhileWaiting) {
			navigate('another session');
		}
		listed = true;
		onDidChangeSessions.fire({ added: [], removed: [], changed: [] });
		return log;
	}

	test('opens the linked session once it is listed, also when archived, unless the user navigates first', () => {
		assert.deepStrictEqual({
			listed: run({ listed: true }),
			listedLater: run({}),
			navigatedBefore: run({ navigatedBefore: true }),
			navigatesWhileWaiting: run({ navigatesWhileWaiting: true }),
		}, {
			listed: ['open cloud-sandbox-task:/task-1'],
			listedLater: ['request archived sessions', 'open cloud-sandbox-task:/task-1', 'release archived sessions'],
			navigatedBefore: [],
			navigatesWhileWaiting: ['request archived sessions', 'open another session', 'release archived sessions'],
		});
	});
});
