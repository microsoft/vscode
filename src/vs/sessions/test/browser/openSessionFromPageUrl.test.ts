/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../base/common/async.js';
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

	/**
	 * Runs a scenario and returns what happens, in order. The linked session is listed `now`, `later` as a provider
	 * lists it, as it is looked up (`onLookUp`), such as an older task, or as it is looked up again once the providers
	 * listed the account's sessions (`afterSignIn`).
	 */
	async function run(scenario: { listed: 'now' | 'later' | 'onLookUp' | 'afterSignIn'; navigatedBefore?: boolean; navigatesWhileWaiting?: boolean }): Promise<string[]> {
		const store = disposables.add(new DisposableStore());
		const resource = cloudSandboxTaskResource('task-1');
		const log: string[] = [];
		let listed = scenario.listed === 'now';
		let lookUps = 0;
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const archivedSessionItems = observableValue<ReturnType<ISessionsManagementService['archivedSessionItems']['get']>>('archivedSessionItems', { available: true, state: 'idle' });
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			getSession: candidate => listed && isEqual(candidate, resource) ? upcastPartial<ISession>({ resource }) : undefined,
			resolveSessionResource: async candidate => {
				log.push('look up');
				lookUps++;
				listed ||= scenario.listed === 'onLookUp' || scenario.listed === 'afterSignIn' && lookUps === 2;
				return candidate;
			},
			acquireArchivedSessionItems: () => {
				log.push('request archived sessions');
				return toDisposable(() => log.push('release archived sessions'));
			},
			archivedSessionItems,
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
		await timeout(0);
		if (scenario.navigatesWhileWaiting) {
			navigate('another session');
		}
		if (scenario.listed === 'later') {
			listed = true;
			onDidChangeSessions.fire({ added: [], removed: [], changed: [] });
		}
		archivedSessionItems.set({ available: true, state: 'loaded' }, undefined);
		await timeout(0);
		return log;
	}

	test('opens the linked session once it is listed, also when archived or older, unless the user navigates first', async () => {
		const task = 'open cloud-sandbox-task:/task-1';
		assert.deepStrictEqual({
			listed: await run({ listed: 'now' }),
			listedLater: await run({ listed: 'later' }),
			olderTask: await run({ listed: 'onLookUp' }),
			afterSignIn: await run({ listed: 'afterSignIn' }),
			navigatedBefore: await run({ listed: 'later', navigatedBefore: true }),
			navigatesWhileWaiting: await run({ listed: 'later', navigatesWhileWaiting: true }),
		}, {
			listed: [task],
			listedLater: ['request archived sessions', 'look up', task, 'release archived sessions'],
			olderTask: ['request archived sessions', 'look up', task, 'release archived sessions'],
			afterSignIn: ['request archived sessions', 'look up', 'look up', task, 'release archived sessions'],
			navigatedBefore: [],
			navigatesWhileWaiting: ['request archived sessions', 'look up', 'open another session', 'release archived sessions'],
		});
	});
});
