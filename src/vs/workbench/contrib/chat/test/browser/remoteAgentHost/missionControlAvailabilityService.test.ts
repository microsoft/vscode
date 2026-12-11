/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { GitHubEnvironmentsAvailabilityTreatment, GitHubEnvironmentsAvailableContext } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { GITHUB_ENVIRONMENTS_POLICY_KEY, type GitHubEnvironmentsHostPolicyState } from '../../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import type { RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { NullWorkbenchAssignmentService } from '../../../../../services/assignment/test/common/nullAssignmentService.js';
import { MissionControlAvailabilityService } from '../../../browser/remoteAgentHost/missionControlAvailabilityService.js';

suite('Mission Control experiment availability', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(initial: Promise<boolean | undefined>) {
		const refetched = store.add(new Emitter<void>());
		const requests: string[] = [];
		const errors: (string | Error)[] = [];
		let treatment = initial;
		const assignments = new class extends NullWorkbenchAssignmentService {
			override readonly onDidRefetchAssignments = refetched.event;
			override async getTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
				requests.push(name);
				return await treatment as T | undefined;
			}
		}();
		const context = new MockContextKeyService();
		const rootChanged = store.add(new Emitter<RootState>());
		const hostStarted = store.add(new Emitter<void>());
		const currentRoot: RootState = { agents: [], activeSessions: 0, config: { schema: { type: 'object', properties: {} }, values: {} } };
		const agentHostService = new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = hostStarted.event;
			override readonly rootState = {
				get value() { return currentRoot; },
				get verifiedValue() { return currentRoot; },
				onDidChange: rootChanged.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			};
		}();
		const service = store.add(new MissionControlAvailabilityService(assignments, context, new class extends NullLogService {
			override error(message: string | Error): void { errors.push(message); }
		}(), agentHostService));
		return {
			service, context, requests, errors,
			refetch: (value: Promise<boolean | undefined>) => { treatment = value; refetched.fire(); },
		};
	}

	for (const treatment of [undefined, true, false]) {
		test(`resolves availability without a user-setting override: ${treatment}`, async () => {
			const pending = new DeferredPromise<boolean | undefined>();
			const { service, context, requests } = fixture(pending.p);
			const initial = service.available.get();
			await pending.complete(treatment);
			await timeout(0);
			assert.deepStrictEqual({
				initial,
				available: service.available.get(),
				context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key),
				requests,
			}, {
				initial: undefined, available: treatment !== false, context: treatment !== false,
				requests: [GitHubEnvironmentsAvailabilityTreatment],
			});
		});
	}

	test('refetching assignments disables and restores availability', async () => {
		const { service, refetch } = fixture(Promise.resolve(true));
		await timeout(0);
		const states = [service.available.get()];
		for (const value of [false, true]) {
			refetch(Promise.resolve(value));
			await timeout(0);
			states.push(service.available.get());
		}
		assert.deepStrictEqual(states, [true, false, true]);
	});

	test('a stale initial assignment cannot override a newer disablement', async () => {
		const initial = new DeferredPromise<boolean | undefined>();
		const { service, refetch } = fixture(initial.p);
		refetch(Promise.resolve(false));
		await timeout(0);
		await initial.complete(true);
		await timeout(0);
		assert.strictEqual(service.available.get(), false);
	});

	test('assignment errors fail closed, are logged, and recover on refetch', async () => {
		const pending = new DeferredPromise<boolean | undefined>();
		const { service, refetch, errors } = fixture(pending.p);
		await pending.error(new Error('assignment failed'));
		await timeout(0);
		const afterFailure = service.available.get();
		refetch(Promise.resolve(true));
		await timeout(0);
		assert.deepStrictEqual({ afterFailure, recovered: service.available.get(), errors: errors.length }, {
			afterFailure: false, recovered: true, errors: 1,
		});
	});

	test('reads host-advertised remoteControl policy from rootState and updates context key', async () => {
		const rootChanged = store.add(new Emitter<RootState>());
		const hostStarted = store.add(new Emitter<void>());
		let currentRoot: RootState = { agents: [], activeSessions: 0, config: { schema: { type: 'object', properties: {} }, values: {} } };
		const agentHostService = new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = hostStarted.event;
			override readonly rootState = {
				get value() { return currentRoot; },
				get verifiedValue() { return currentRoot; },
				onDidChange: rootChanged.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			};
		}();
		const assignments = new class extends NullWorkbenchAssignmentService {
			override async getTreatment<T extends string | number | boolean>(): Promise<T | undefined> {
				return true as T;
			}
		}();
		const context = new MockContextKeyService();
		const service = store.add(new MissionControlAvailabilityService(assignments, context, new NullLogService(), agentHostService));
		await timeout(0);

		const setHostPolicy = (state: GitHubEnvironmentsHostPolicyState | undefined) => {
			currentRoot = {
				agents: [],
				activeSessions: 0,
				config: {
					schema: { type: 'object', properties: {} },
					values: state === undefined ? {} : { [GITHUB_ENVIRONMENTS_POLICY_KEY]: { schemaVersion: 1, state } },
				},
			};
			rootChanged.fire(currentRoot);
		};

		const initial = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('requireSSOUnsatisfied');
		const ssoDenied = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('allowed');
		const allowed = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('disabled');
		const disabled = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };

		assert.deepStrictEqual({ initial, ssoDenied, allowed, disabled }, {
			initial: { policy: undefined, context: true },
			ssoDenied: { policy: 'requireSSOUnsatisfied', context: false },
			allowed: { policy: 'allowed', context: true },
			disabled: { policy: 'disabled', context: false },
		});
	});
});
