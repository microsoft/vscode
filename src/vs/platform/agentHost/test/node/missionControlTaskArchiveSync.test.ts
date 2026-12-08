/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import type { IAgentSessionMetadata } from '../../common/agent.js';
import { IAgentService } from '../../common/agentService.js';
import { CloudSandboxRequestError } from '../../common/cloudSandboxAgentHost.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { SessionStatus, buildDefaultChatUri, withSessionExternal } from '../../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import type { IMissionControlApiResponse } from '../../node/missionControl/missionControlEnvironment.js';
import { MissionControlTaskArchiveSync } from '../../node/missionControl/missionControlTaskArchiveSync.js';

const at = '2026-10-02T21:00:00Z';
const api = 'cmc_internal/api/agents';
const list = `GET ${api}/sessions?environment_id=env&page_size=100`;

interface IFakeTask {
	archived: boolean;
	readonly sessionCount: number;
}

suite('MissionControlTaskArchiveSync', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;
	setup(() => { clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
	teardown(() => sinon.restore());

	/**
	 * Creates the sync over local sessions and a fake Mission Control listing `listed` (resource to task ID) and `tasks`.
	 * An `unrestored` local session is only in the session listing. Archiving a task in `conflicts` fails as already
	 * archived, and listing sessions fails with `listingError`.
	 */
	function fixture({ local = [], listed = new Map(), tasks = new Map(), conflicts = new Set(), enabled = { value: true }, listingError }: {
		local?: readonly { readonly resource: string; readonly status: SessionStatus; readonly external?: boolean; readonly unrestored?: boolean }[];
		listed?: Map<string, string>;
		tasks?: Map<string, IFakeTask>;
		conflicts?: ReadonlySet<string>;
		enabled?: { value: boolean };
		listingError?: Error;
	} = {}) {
		const instantiation = store.add(new TestInstantiationService());
		const log = store.add(new NullLogService());
		const warnings = sinon.spy(log, 'warn');
		instantiation.stub(ILogService, log);
		const state = store.add(new AgentHostStateManager(log));
		for (const { resource, status, external } of local.filter(session => !session.unrestored)) {
			state.restoreSession({ resource, defaultChat: buildDefaultChatUri(resource), provider: 'copilotcli', title: resource, status, createdAt: at, modifiedAt: at, _meta: external ? withSessionExternal(undefined, true) : undefined }, [], creationTimeChatStorageResource);
		}
		instantiation.stub(IAgentHostStateManager, state);
		instantiation.stub(IAgentService, new class extends mock<IAgentService>() {
			override async listSessions(): Promise<IAgentSessionMetadata[]> {
				return local.map(({ resource, status, external }) => ({ session: URI.parse(resource), startTime: 0, modifiedTime: 0, status, _meta: external ? withSessionExternal(undefined, true) : undefined }));
			}
		}());
		const requests: string[] = [];
		const request = async (method: 'GET' | 'POST', path: string): Promise<IMissionControlApiResponse> => {
			requests.push(`${method} ${path}`);
			if (method === 'GET' && path.startsWith(`${api}/sessions?`)) {
				if (listingError) {
					throw listingError;
				}
				return { data: { sessions: [...listed].map(([resource, taskId]) => ({ id: `s-${taskId}`, task_id: taskId, ahp_resource_uri: resource })) } };
			}
			const batch = /^tasks\/batch\?task_ids=(?<ids>.*)$/.exec(path.slice(api.length + 1));
			if (method === 'GET' && batch?.groups) {
				return { data: { tasks: batch.groups.ids.split(',').flatMap(id => tasks.has(id) ? [{ id, archived_at: tasks.get(id)!.archived ? at : null, session_count: tasks.get(id)!.sessionCount }] : []) } };
			}
			const post = /^tasks\/(?<id>[^/]+)\/(?<action>archive|unarchive)$/.exec(path.slice(api.length + 1));
			const task = post?.groups && tasks.get(post.groups.id);
			if (method === 'POST' && post?.groups && task) {
				const archive = post.groups.action === 'archive';
				if (task.archived === archive || (archive && conflicts.has(post.groups.id))) {
					throw new CloudSandboxRequestError(409, 'conflict', undefined, { code: archive ? 'task_already_archived' : 'task_not_archived' });
				}
				task.archived = archive;
				return { data: {} };
			}
			throw new Error(`Unexpected request: ${method} ${path}`);
		};
		const sync = store.add(instantiation.createInstance(MissionControlTaskArchiveSync, 'env', request, () => enabled.value));
		const setArchived = (resource: string, isArchived: boolean) => state.dispatchServerAction(resource, { type: ActionType.SessionIsArchivedChanged, isArchived });
		return { sync, requests, setArchived, warnings: () => warnings.getCalls().map(call => call.args[0]) };
	}

	test('applies local archive and unarchive to the session\'s task', async () => {
		const tasks = new Map([['t1', { archived: false, sessionCount: 1 }]]);
		const { requests, setArchived, warnings } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }], listed: new Map([['ahp-session:/a', 't1']]), tasks });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(2_100);
		setArchived('ahp-session:/a', false);
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ requests, archived: tasks.get('t1')!.archived, warnings: warnings() }, {
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`, `POST ${api}/tasks/t1/unarchive`],
			archived: false,
			warnings: [],
		});
	});

	test('archives only tasks without other sessions, treating a conflict as archived', async () => {
		const local = ['a', 'b', 'c'].map(name => ({ resource: `ahp-session:/${name}`, status: SessionStatus.Idle }));
		const tasks = new Map([['t1', { archived: false, sessionCount: 1 }], ['t2', { archived: false, sessionCount: 2 }], ['t3', { archived: false, sessionCount: 1 }]]);
		const { requests, setArchived, warnings } = fixture({ local, listed: new Map([['ahp-session:/a', 't1'], ['ahp-session:/b', 't2'], ['ahp-session:/c', 't3']]), tasks, conflicts: new Set(['t3']) });

		for (const { resource } of local) {
			setArchived(resource, true);
		}
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ requests, warnings: warnings() }, {
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1,t2,t3`, `POST ${api}/tasks/t1/archive`, `POST ${api}/tasks/t3/archive`],
			warnings: [],
		});
	});

	test('looks up an unlisted session again before giving up', async () => {
		const { requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }] });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(200_000);

		assert.deepStrictEqual(requests, [list, list, list]);
	});

	test('does not look up sessions again after a failed listing', async () => {
		const { requests, setArchived, warnings } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }], listingError: new CloudSandboxRequestError(429, 'throttled', 60) });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(200_000);

		assert.deepStrictEqual({ requests, warnings: warnings() }, {
			requests: [list],
			warnings: ['[AgentHost] Mission Control could not list sessions to sync task archive state: throttled'],
		});
	});

	test('keeps changes and the startup pass while sharing is disabled until it resumes, repairing the first publication after that', async () => {
		const enabled = { value: false };
		const tasks = new Map([['t1', { archived: false, sessionCount: 1 }], ['t2', { archived: false, sessionCount: 1 }]]);
		const { sync, requests, setArchived } = fixture({
			local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }, { resource: 'ahp-session:/b', status: SessionStatus.Idle | SessionStatus.IsArchived }],
			listed: new Map([['ahp-session:/a', 't1'], ['ahp-session:/b', 't2']]),
			tasks,
			enabled,
		});

		// Archiving emits the session's envelope, which isn't published while sharing is disabled.
		setArchived('ahp-session:/a', true);
		sync.observePublication('ahp-session:/a', 1, true);
		sync.observeAcknowledgement('ahp-session:/a', 1);
		await clock.tickAsync(200_000);
		const whileDisabled = [...requests];
		enabled.value = true;
		sync.resume();
		await clock.tickAsync(2_100);
		// The session's first publication since sharing resumed unarchives its task.
		tasks.get('t1')!.archived = false;
		sync.observePublication('ahp-session:/a', 2, true);
		sync.observeAcknowledgement('ahp-session:/a', 2);
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ whileDisabled, requests, archived: [...tasks].filter(([, task]) => task.archived).map(([id]) => id) }, {
			whileDisabled: [],
			requests: [list, `GET ${api}/tasks/batch?task_ids=t2`, `POST ${api}/tasks/t2/archive`, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			archived: ['t1', 't2'],
		});
	});

	test('archives the task of a session listed on a later lookup', async () => {
		const listed = new Map<string, string>();
		const { requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }], listed, tasks: new Map([['t1', { archived: false, sessionCount: 1 }]]) });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(2_100);
		listed.set('ahp-session:/a', 't1');
		await clock.tickAsync(32_000);

		assert.deepStrictEqual(requests, [list, list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`]);
	});

	test('ignores external sessions', async () => {
		const { requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle, external: true }], listed: new Map([['ahp-session:/a', 't1']]) });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(200_000);

		assert.deepStrictEqual(requests, []);
	});

	test('archives a published archived session\'s task once Mission Control acknowledges ingesting the publication, only once', async () => {
		const { sync, requests } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle | SessionStatus.IsArchived }], listed: new Map([['ahp-session:/a', 't1']]), tasks: new Map([['t1', { archived: false, sessionCount: 1 }]]) });

		sync.observePublication('ahp-session:/a', 5, true);
		sync.observeAcknowledgement('ahp-session:/a', 4);
		await clock.tickAsync(2_100);
		const beforeIngest = [...requests];
		sync.observeAcknowledgement('ahp-session:/a', 5);
		await clock.tickAsync(2_100);
		sync.observePublication('ahp-session:/a', 6, true);
		sync.observeAcknowledgement('ahp-session:/a', 6);
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ beforeIngest, requests }, {
			beforeIngest: [],
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
		});
	});

	test('archives the task again once Mission Control ingests the archived publication that follows a publication of an unannounced unarchive', async () => {
		const tasks = new Map([['t1', { archived: false, sessionCount: 1 }]]);
		const { sync, requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle | SessionStatus.IsArchived }], listed: new Map([['ahp-session:/a', 't1']]), tasks });

		sync.observePublication('ahp-session:/a', 1, true);
		sync.observeAcknowledgement('ahp-session:/a', 1);
		await clock.tickAsync(2_100);
		// Unarchiving and archiving again within the summary debounce publishes both changes and announces neither.
		setArchived('ahp-session:/a', false);
		sync.observePublication('ahp-session:/a', 2, false);
		setArchived('ahp-session:/a', true);
		sync.observePublication('ahp-session:/a', 3, true);
		sync.observeAcknowledgement('ahp-session:/a', 2);
		await clock.tickAsync(2_100);
		const beforeIngest = [...requests];
		// Ingesting the unarchive reactivates the task.
		tasks.get('t1')!.archived = false;
		sync.observeAcknowledgement('ahp-session:/a', 3);
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ beforeIngest, requests, archived: tasks.get('t1')!.archived }, {
			beforeIngest: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			archived: true,
		});
	});

	test('does not archive a published session that was unarchived before its archive was announced', async () => {
		const { sync, requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }], listed: new Map([['ahp-session:/a', 't1']]), tasks: new Map([['t1', { archived: false, sessionCount: 1 }]]) });

		// Archiving publishes the session right away, and unarchiving it within the summary debounce announces no change.
		setArchived('ahp-session:/a', true);
		sync.observePublication('ahp-session:/a', 1, true);
		sync.observeAcknowledgement('ahp-session:/a', 1);
		setArchived('ahp-session:/a', false);
		await clock.tickAsync(200_000);

		assert.deepStrictEqual(requests, []);
	});

	test('archives the task a publication creates after the session\'s lookups were exhausted', async () => {
		const listed = new Map<string, string>();
		const tasks = new Map([['t1', { archived: false, sessionCount: 1 }]]);
		const { sync, requests, setArchived } = fixture({ local: [{ resource: 'ahp-session:/a', status: SessionStatus.Idle }], listed, tasks });

		setArchived('ahp-session:/a', true);
		await clock.tickAsync(200_000);
		listed.set('ahp-session:/a', 't1');
		sync.observePublication('ahp-session:/a', 1, true);
		sync.observeAcknowledgement('ahp-session:/a', 1);
		await clock.tickAsync(2_100);

		assert.deepStrictEqual({ requests, archived: tasks.get('t1')!.archived }, {
			requests: [list, list, list, list, `GET ${api}/tasks/batch?task_ids=t1`, `POST ${api}/tasks/t1/archive`],
			archived: true,
		});
	});

	test('archives the tasks of locally archived sessions once after startup, including unrestored ones, never unarchiving', async () => {
		const archived = SessionStatus.Idle | SessionStatus.IsArchived;
		const tasks = new Map([
			['t1', { archived: false, sessionCount: 1 }],
			['t2', { archived: false, sessionCount: 2 }],
			['t3', { archived: true, sessionCount: 1 }],
			['t4', { archived: true, sessionCount: 1 }],
			['t5', { archived: false, sessionCount: 1 }],
		]);
		const { requests } = fixture({
			local: [
				{ resource: 'ahp-session:/a', status: archived, unrestored: true },
				{ resource: 'ahp-session:/b', status: archived },
				{ resource: 'ahp-session:/c', status: archived },
				{ resource: 'ahp-session:/d', status: SessionStatus.Idle },
				{ resource: 'ahp-session:/e', status: archived, external: true },
			],
			listed: new Map(['a', 'b', 'c', 'd', 'e'].map((name, i) => [`ahp-session:/${name}`, `t${i + 1}`])),
			tasks,
		});

		await clock.tickAsync(59_000);
		assert.deepStrictEqual(requests, []);
		await clock.tickAsync(200_000);

		assert.deepStrictEqual({ requests, archived: [...tasks].filter(([, task]) => task.archived).map(([id]) => id) }, {
			requests: [list, `GET ${api}/tasks/batch?task_ids=t1,t2,t3`, `POST ${api}/tasks/t1/archive`],
			archived: ['t1', 't3', 't4'],
		});
	});
});
