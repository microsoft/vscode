/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The step of the Milestone Assignment workflow (.github/workflows/milestone-assignment.yml). It only uses the
// workflow's GITHUB_TOKEN.

type RequestParameters = Readonly<Record<string, string | number>>;

interface IGitHub {
	request<T>(route: string, parameters?: RequestParameters): Promise<{ readonly data: T }>;
	paginate<T>(route: string, parameters?: RequestParameters): Promise<T[]>;
}

interface IContext {
	readonly repo: { readonly owner: string; readonly repo: string };
	readonly payload: {
		/** The issue when the event happened. */
		readonly issue?: { readonly number: number; readonly closed_at?: string | null };
		/** Who closed the issue. */
		readonly sender?: { readonly login: string };
	};
}

interface ICore {
	info(message: string): void;
}

interface IIssue {
	readonly title: string;
	readonly state_reason?: string | null;
	readonly closed_at?: string | null;
	readonly milestone?: { readonly title: string } | null;
	readonly labels: readonly ({ readonly name?: string } | string)[];
}

interface IMilestone {
	readonly number: number;
	readonly title: string;
	readonly state: string;
	readonly due_on: string | null;
}

/** The milestones that are used for planning, which the release that ships the fix replaces. */
const planningMilestones = ['Backlog', 'On Deck', 'Backlog Candidates'];
/** The label of a fix for the release that is already frozen. */
const candidateLabel = 'candidate';
/** The label of the endgame plan of a release. Its title starts with the release, as in "1.150.0 Endgame". */
const endgamePlanLabel = 'endgame-plan';
/** A release is due on the day of its code freeze. From this time (UTC) on that day, fixes ship with the next release. */
const freezeTime = 'T05:00:00Z';

/**
 * Returns the milestone of the release that ships the fix of an issue, or `undefined` when there is none.
 */
function selectMilestone(title: string, labels: readonly string[], closedAt: number, milestones: readonly IMilestone[]): IMilestone | undefined {
	if (labels.includes(endgamePlanLabel)) {
		// An endgame plan is closed when the next release is already in development, but it names its own release.
		const version = /^(?<version>\d+\.\d+\.\d+)\b/.exec(title)?.groups?.version;
		return milestones.find(milestone => milestone.title === version);
	}

	// A release is named like 1.150.0 and its recovery releases like 1.150.1.
	const releases = milestones.flatMap(milestone => {
		const version = /^(?<line>\d+\.\d+)\.(?<patch>\d+)$/.exec(milestone.title)?.groups;
		return version ? [{ milestone, line: version.line, patch: Number(version.patch) }] : [];
	});
	// The releases with a code freeze, starting with the one that freezes first. Recovery releases often have no due date.
	const planned = releases
		.flatMap(({ milestone, line, patch }) => patch === 0 && milestone.due_on ? [{ milestone, line, freeze: Date.parse(milestone.due_on.slice(0, 10) + freezeTime) }] : [])
		.sort((a, b) => a.freeze - b.freeze);

	if (labels.includes(candidateLabel)) {
		// A candidate ships with the release that was frozen last, in its latest recovery release if it has one. A
		// milestone that is still open is preferred.
		const frozen = planned.findLast(release => release.freeze <= closedAt);
		const recoveries = releases.filter(release => release.line === frozen?.line).sort((a, b) => b.patch - a.patch);
		const release = recoveries.find(({ milestone }) => milestone.state === 'open') ?? recoveries.at(0);
		if (release) {
			return release.milestone;
		}
	}

	// The fix ships with the release in development: the first one that is not frozen yet.
	return planned.find(release => release.freeze > closedAt)?.milestone;
}

/**
 * Returns whether a person has write access to the repository.
 */
async function hasWriteAccess(github: IGitHub, owner: string, repo: string, username: string): Promise<boolean> {
	try {
		const { data } = await github.request<{ readonly permission: string }>('GET /repos/{owner}/{repo}/collaborators/{username}/permission', { owner, repo, username });
		return data.permission === 'admin' || data.permission === 'write';
	} catch (error) {
		// An app that is not a user has no permission to look up.
		if ((error as { readonly status?: number }).status === 404) {
			return false;
		}
		throw error;
	}
}

/**
 * Sets the milestone of the issue of the event, which was closed as completed, to the release that ships its fix. Keeps
 * the milestone of an issue that already has a release, or that was closed by someone without write access.
 */
export async function assignMilestone(github: IGitHub, context: IContext, core: ICore): Promise<void> {
	const { owner, repo } = context.repo;
	const issueNumber = context.payload.issue?.number;
	const closedAt = context.payload.issue?.closed_at;
	const closer = context.payload.sender?.login;
	if (!issueNumber || !closedAt || !closer) {
		throw new Error('The event has no closed issue or no sender.');
	}

	// Reads the issue again because it may have changed since it was closed.
	const { data: issue } = await github.request<IIssue>('GET /repos/{owner}/{repo}/issues/{issue_number}', { owner, repo, issue_number: issueNumber });
	if (issue.state_reason !== 'completed' || !issue.closed_at) {
		core.info(`#${issueNumber} is no longer closed as completed.`);
		return;
	}
	// The sender closed the issue at the time of the event. A closure after it has its own run, with its own sender.
	if (Date.parse(issue.closed_at) !== Date.parse(closedAt)) {
		core.info(`#${issueNumber} was closed again after this event.`);
		return;
	}
	// Keeps a release that someone chose.
	if (issue.milestone && !planningMilestones.includes(issue.milestone.title)) {
		core.info(`#${issueNumber} already has the milestone ${issue.milestone.title}.`);
		return;
	}
	// Anyone can close their own issue as completed, but only the team knows that a fix ships.
	if (!await hasWriteAccess(github, owner, repo, closer)) {
		core.info(`#${issueNumber} was closed by ${closer}, who has no write access.`);
		return;
	}

	const milestones = await github.paginate<IMilestone>('GET /repos/{owner}/{repo}/milestones', { owner, repo, state: 'all', per_page: 100 });
	const labels = issue.labels.flatMap(label => typeof label === 'string' ? label : label.name ?? []);
	const milestone = selectMilestone(issue.title, labels, Date.parse(issue.closed_at), milestones);
	if (!milestone) {
		throw new Error(`Found no milestone for #${issueNumber} "${issue.title}".`);
	}

	await github.request('PATCH /repos/{owner}/{repo}/issues/{issue_number}', { owner, repo, issue_number: issueNumber, milestone: milestone.number });
	core.info(`Set the milestone of #${issueNumber} to ${milestone.title}.`);
}
