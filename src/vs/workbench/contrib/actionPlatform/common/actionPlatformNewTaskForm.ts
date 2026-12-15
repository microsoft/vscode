/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SelectionState, selectionState } from './actionPlatformTaskList.js';

const REPOSITORY_URL = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]+@)?(?<host>[^/:\s]+)(?::\d+)?[:/](?<owner>[^/\s?#]+)\/(?<name>[^/\s?#]+)/;
const OWNER_REPOSITORY = /^(?<owner>[^/\s:@]+)\/(?<name>[^/\s:@]+)$/;

function repositoryName(name: string): string {
	return name.replace(/\.git$/, '');
}

/**
 * The `host/owner/name` form of a repository url (https, ssh or scp style), lower-cased, or undefined when it is not one.
 */
export function normalizeRepositoryUrl(url: string | undefined): string | undefined {
	const match = REPOSITORY_URL.exec((url ?? '').trim().toLowerCase());

	if (!match?.groups) {
		return undefined;
	}

	const host = match.groups.host.replace(/^www\./, '');

	if (!host.includes('.')) {
		return undefined;
	}

	return `${host}/${match.groups.owner}/${repositoryName(match.groups.name)}`;
}

/**
 * The lower-cased `owner/name` of a repository url or of a bare `owner/name`.
 */
export function ownerRepository(value: string | undefined): string | undefined {
	const normalized = normalizeRepositoryUrl(value);

	if (normalized) {
		return normalized.split('/').slice(1).join('/');
	}

	const match = OWNER_REPOSITORY.exec((value ?? '').trim().toLowerCase());

	return match?.groups ? `${match.groups.owner}/${repositoryName(match.groups.name)}` : undefined;
}

/**
 * The normalized repository an issue url belongs to.
 */
export function issueRepository(issueUrl: string): string | undefined {
	return normalizeRepositoryUrl(issueUrl);
}

export interface IResolvableApp {
	readonly key: string;
	readonly url?: string;
}

export interface IIssueApplicationMatch {
	readonly kind: 'none' | 'one' | 'many';
	readonly keys: readonly string[];
}

function matchOf(keys: readonly string[]): IIssueApplicationMatch {
	return { kind: keys.length === 0 ? 'none' : keys.length === 1 ? 'one' : 'many', keys };
}

/**
 * The apps linked to a repository: first those whose normalized repository url is equal, then, for a repository given without host, those with the exact owner/name. Never a fuzzy match.
 */
export function resolveIssueApplications(repository: string | undefined, apps: readonly IResolvableApp[]): IIssueApplicationMatch {
	const normalized = normalizeRepositoryUrl(repository);

	if (normalized) {
		return matchOf(apps.filter(app => normalizeRepositoryUrl(app.url) === normalized).map(app => app.key));
	}

	const exact = ownerRepository(repository);

	if (!exact) {
		return matchOf([]);
	}

	return matchOf(apps.filter(app => ownerRepository(app.url) === exact).map(app => app.key));
}

export interface IIssueInput {
	readonly number: number;
	readonly url: string;
	readonly title: string;
}

export interface IIssuePlanApp extends IResolvableApp {
	readonly cloned: boolean;
}

export type IssueNotice = 'none' | 'many' | 'notCloned';

export interface IIssuePlan {
	readonly selected: readonly string[];
	readonly candidates: readonly string[];
	readonly notice: IssueNotice | undefined;
}

/**
 * Which apps a task started from an issue selects: only the identified app, never the apps of a previous task and never all of them.
 */
export function planIssueApplications(issue: IIssueInput, apps: readonly IIssuePlanApp[], appKey?: string, repository?: string): IIssuePlan {
	const explicit = appKey ? apps.find(app => app.key === appKey) : undefined;
	const match = explicit ? matchOf([explicit.key]) : resolveIssueApplications(repository ?? issueRepository(issue.url), apps);
	const cloned = match.keys.filter(key => apps.find(app => app.key === key)?.cloned);

	if (match.kind === 'none') {
		return { selected: [], candidates: [], notice: 'none' };
	}

	if (!cloned.length) {
		return { selected: [], candidates: [], notice: 'notCloned' };
	}

	if (cloned.length === 1) {
		return { selected: cloned, candidates: [], notice: undefined };
	}

	return { selected: [], candidates: cloned, notice: 'many' };
}

export interface IApplicationRow {
	readonly key: string;
	readonly projectName: string;
	readonly appName: string;
	readonly repository?: string;
}

export interface IApplicationFilter {
	readonly search: string;
	readonly showSelected: boolean;
	readonly selected: ReadonlySet<string>;
}

export interface IApplicationGroup<T extends IApplicationRow> {
	readonly project: string;
	readonly apps: readonly T[];
	readonly total: number;
	readonly selectedCount: number;
	readonly state: SelectionState;
}

/**
 * Groups apps by project in first-seen order. The search matches the app name, the group name and the repository, case insensitive; a group name match keeps the whole group. Show selected keeps only selected apps. Empty groups are left out.
 */
export function groupApplications<T extends IApplicationRow>(rows: readonly T[], filter: IApplicationFilter): IApplicationGroup<T>[] {
	const needle = filter.search.trim().toLowerCase();
	const projects = new Map<string, T[]>();

	for (const row of rows) {
		projects.set(row.projectName, [...(projects.get(row.projectName) ?? []), row]);
	}

	const groups: IApplicationGroup<T>[] = [];

	for (const [project, all] of projects) {
		const groupMatches = !!needle && project.toLowerCase().includes(needle);
		const apps = all.filter(row => {
			if (filter.showSelected && !filter.selected.has(row.key)) {
				return false;
			}

			return !needle || groupMatches || row.appName.toLowerCase().includes(needle) || (row.repository ?? '').toLowerCase().includes(needle);
		});

		if (apps.length) {
			groups.push({
				project,
				apps,
				total: all.length,
				selectedCount: all.filter(row => filter.selected.has(row.key)).length,
				state: selectionState(apps.map(row => row.key), filter.selected),
			});
		}
	}

	return groups;
}

/**
 * Keys the Select All action adds: every app, or only the matches of an active search. The Show Selected view does not narrow it.
 */
export function selectAllKeys<T extends IApplicationRow>(rows: readonly T[], search: string): string[] {
	return groupApplications(rows, { search, showSelected: false, selected: new Set() }).flatMap(group => group.apps.map(row => row.key));
}

/**
 * Whether toggling a group selects its apps: it selects unless every one is already selected.
 */
export function groupToggleSelects(keys: readonly string[], selected: ReadonlySet<string>): boolean {
	return selectionState(keys, selected) !== 'all';
}

/**
 * Groups open on a new form: a task from an issue opens only the groups with a selected app; a manual task also keeps the persisted ones.
 */
export function initialExpansion(rows: readonly IApplicationRow[], selected: ReadonlySet<string>, fromIssue: boolean, persisted: readonly string[] | undefined): Set<string> {
	const expanded = new Set(fromIssue ? [] : persisted ?? []);

	for (const row of rows) {
		if (selected.has(row.key)) {
			expanded.add(row.projectName);
		}
	}

	return expanded;
}

/**
 * An active search opens every group with a match without touching the stored expansion.
 */
export function isGroupExpanded(project: string, expanded: ReadonlySet<string>, search: string): boolean {
	return !!search.trim() || expanded.has(project);
}

export interface IFormOrigin {
	readonly title: string;
	readonly description: string;
}

export interface IEditableFields {
	readonly title: string;
	readonly description: string;
}

/**
 * Whether the user changed the form: against the issue or draft it was opened from, or against empty.
 */
export function isFormEdited(form: IEditableFields, origin: IFormOrigin | undefined): boolean {
	return form.title.trim() !== (origin?.title ?? '').trim() || form.description.trim() !== (origin?.description ?? '').trim();
}

/**
 * Switching to another issue replaces an intact form and asks before replacing an edited one.
 */
export function issueSwitchAction(form: IEditableFields, origin: IFormOrigin | undefined): 'replace' | 'confirm' {
	return isFormEdited(form, origin) ? 'confirm' : 'replace';
}

/**
 * Numbers async requests so a response that is not the latest one can be ignored.
 */
export class RequestTracker {

	private latest = 0;

	begin(): number {
		return ++this.latest;
	}

	isCurrent(request: number): boolean {
		return request === this.latest;
	}

	invalidate(): void {
		this.latest++;
	}
}
