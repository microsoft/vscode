/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { assignMilestone } from '../../../.github/actions/milestone-assignment/milestoneAssignment.ts';

interface IIssue {
	readonly title: string;
	readonly state_reason: string;
	readonly closed_at: string | null;
	readonly milestone: { readonly title: string } | null;
	readonly labels: readonly { readonly name: string }[];
}

/** 1.150.0 is in development. 1.149.0 was frozen last, and 1.148.0 before it has a recovery release. */
const milestones = [
	{ number: 1, title: 'Backlog', state: 'open', due_on: null },
	{ number: 2, title: '1.148.0', state: 'closed', due_on: '2026-11-23T00:00:00Z' },
	{ number: 3, title: '1.148.1', state: 'closed', due_on: null },
	{ number: 4, title: '1.149.0', state: 'open', due_on: '2026-11-30T00:00:00Z' },
	{ number: 5, title: '1.150.0', state: 'open', due_on: '2026-12-07T00:00:00Z' },
	{ number: 6, title: '1.151.0', state: 'open', due_on: '2026-12-14T00:00:00Z' },
];

/** The `permission` of the people of the fake repository, or the HTTP status of the request for it. */
const permissions: Record<string, string | number> = { member: 'write', admin: 'admin', reporter: 'read', app: 404, outage: 500 };

/** Tuesday, December 1. */
const closedAt = '2026-12-01T12:00:00Z';

/**
 * Closes issue 100 of a fake repository on Tuesday, December 1, and returns the title of the milestone that was
 * set, or else what was logged or thrown. `eventClosedAt` is the time of the closure of the event, when the issue
 * was closed again after it.
 */
async function close(overrides: Partial<IIssue> = {}, closer = 'member', eventClosedAt = overrides.closed_at ?? closedAt): Promise<string> {
	const issue: IIssue = { title: 'Some bug', state_reason: 'completed', closed_at: closedAt, milestone: null, labels: [], ...overrides };
	const messages: string[] = [];
	const github = {
		async request<T>(route: string, parameters: Readonly<Record<string, string | number>> = {}): Promise<{ readonly data: T }> {
			switch (route) {
				case 'GET /repos/{owner}/{repo}/issues/{issue_number}':
					return { data: issue as T };
				case 'GET /repos/{owner}/{repo}/collaborators/{username}/permission': {
					const permission = permissions[parameters.username];
					if (typeof permission === 'number') {
						throw Object.assign(new Error(`HTTP ${permission}`), { status: permission });
					}
					return { data: { permission } as T };
				}
				case 'PATCH /repos/{owner}/{repo}/issues/{issue_number}':
					messages.push(milestones.find(milestone => milestone.number === parameters.milestone)?.title ?? 'unknown');
					return { data: {} as T };
			}
			throw new Error(`Unexpected request: ${route}`);
		},
		async paginate<T>(): Promise<T[]> {
			return milestones as T[];
		}
	};
	const context = { repo: { owner: 'microsoft', repo: 'vscode' }, payload: { issue: { number: 100, closed_at: eventClosedAt }, sender: { login: closer } } };
	try {
		await assignMilestone(github, context, { info: message => messages.push(message) });
	} catch (error) {
		return `error: ${error.message}`;
	}
	return messages[0];
}

suite('Milestone Assignment', () => {

	test('sets the release in development, which changes at the code freeze', async () => {
		assert.deepStrictEqual({
			inDevelopment: await close(),
			beforeFreeze: await close({ closed_at: '2026-12-07T04:59:59Z' }),
			atFreeze: await close({ closed_at: '2026-12-07T05:00:00Z' }),
			planned: await close({ milestone: { title: 'Backlog' } }),
			closedByAdmin: await close({}, 'admin'),
			afterLastRelease: await close({ closed_at: '2026-12-14T05:00:00Z' }),
		}, {
			inDevelopment: '1.150.0',
			beforeFreeze: '1.150.0',
			atFreeze: '1.151.0',
			planned: '1.150.0',
			closedByAdmin: '1.150.0',
			afterLastRelease: 'error: Found no milestone for #100 "Some bug".',
		});
	});

	test('sets the frozen release of a candidate, or its latest recovery release', async () => {
		const labels = [{ name: 'bug' }, { name: 'candidate' }];
		assert.deepStrictEqual({
			frozen: await close({ labels }),
			recovery: await close({ labels, closed_at: '2026-11-25T12:00:00Z' }),
			beforeFirstFreeze: await close({ labels, closed_at: '2026-11-20T12:00:00Z' }),
		}, {
			frozen: '1.149.0',
			recovery: '1.148.1',
			beforeFirstFreeze: '1.148.0',
		});
	});

	test('sets the release that an endgame plan names', async () => {
		const labels = [{ name: 'endgame-plan' }];
		assert.deepStrictEqual({
			named: await close({ labels, title: '1.149.0 Endgame' }),
			unknown: await close({ labels, title: '1.200.0 Endgame' }),
		}, {
			named: '1.149.0',
			unknown: 'error: Found no milestone for #100 "1.200.0 Endgame".',
		});
	});

	test('keeps the milestone of other issues', async () => {
		assert.deepStrictEqual({
			hasRelease: await close({ milestone: { title: '1.149.0' } }),
			reopened: await close({ state_reason: 'reopened', closed_at: null }),
			closedAgain: await close({ closed_at: '2026-12-01T13:00:00Z' }, 'member', closedAt),
			noWriteAccess: await close({}, 'reporter'),
			closedByApp: await close({}, 'app'),
			permissionCheckFails: await close({}, 'outage'),
		}, {
			hasRelease: '#100 already has the milestone 1.149.0.',
			reopened: '#100 is no longer closed as completed.',
			closedAgain: '#100 was closed again after this event.',
			noWriteAccess: '#100 was closed by reporter, who has no write access.',
			closedByApp: '#100 was closed by app, who has no write access.',
			permissionCheckFails: 'error: HTTP 500',
		});
	});
});
