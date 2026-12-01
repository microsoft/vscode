/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/**
 * A small query language over sessions, used by saved Sessions list views. A query is a list of clauses separated by
 * spaces, which a session must all match. Values separated by commas are alternatives, and `-` negates a clause:
 *
 * ```text
 * priority:<=p1 ws:vscode #agent-host -#personal is:unread status:needs-input,error updated:<3d perf
 * ```
 *
 * A word without a field matches the session's title. `OR` (or `|`) separates alternative lists of clauses:
 * `status:needs-input OR is:unread` lists sessions that need input or are unread.
 */

export const SESSION_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const;

export type SessionQueryStatus = 'working' | 'needs-input' | 'done' | 'error' | 'draft';

export const SESSION_QUERY_STATUSES: readonly SessionQueryStatus[] = ['working', 'needs-input', 'done', 'error'];

/** What a query can ask about a session. */
export interface ISessionQueryFacts {
	readonly title: string;
	/** Lowercase tags. */
	readonly tags: readonly string[];
	/** 0 for P0 (most urgent) to 3 for P3; `undefined` when the session has no priority. */
	readonly priority: number | undefined;
	/** Lowercase workspace label. */
	readonly workspace: string | undefined;
	/** Lowercase `owner/name` of the GitHub repository. */
	readonly repository: string | undefined;
	readonly status: SessionQueryStatus;
	readonly unread: boolean;
	/** Whether the session needs the user: a question, a failure or an unread result. */
	readonly needsYou: boolean;
	readonly pinned: boolean;
	readonly archived: boolean;
	readonly quickChat: boolean;
	/** Lowercase states (`open`, `merged`, `closed`) of the session's pull requests. */
	readonly pullRequestStates: readonly string[];
	readonly hasChanges: boolean;
	readonly harness: string;
	readonly environment: string;
	/** Lowercase name of the custom group the session is in, if any. */
	readonly group: string | undefined;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export type SessionQueryField = 'tag' | 'priority' | 'workspace' | 'repository' | 'status' | 'is' | 'has' | 'pr' | 'harness' | 'environment' | 'group' | 'updated' | 'created' | 'text';

type Comparison = '=' | '<' | '<=' | '>' | '>=';

export interface ISessionQueryClause {
	readonly field: SessionQueryField;
	readonly negated: boolean;
	readonly comparison: Comparison;
	/** Lowercase alternatives. */
	readonly values: readonly string[];
	/** The clause as written. */
	readonly source: string;
}

export interface ISessionQuery {
	readonly text: string;
	/** Alternatives separated by `OR`, each a list of clauses that must all match. */
	readonly alternatives: readonly (readonly ISessionQueryClause[])[];
	readonly errors: readonly string[];
}

const FIELD_ALIASES: Readonly<Record<string, SessionQueryField>> = {
	tag: 'tag', tags: 'tag', t: 'tag',
	priority: 'priority', prio: 'priority', p: 'priority',
	workspace: 'workspace', ws: 'workspace', folder: 'workspace',
	repository: 'repository', repo: 'repository',
	status: 'status', s: 'status',
	is: 'is',
	has: 'has',
	pr: 'pr',
	harness: 'harness', agent: 'harness',
	environment: 'environment', env: 'environment',
	group: 'group',
	updated: 'updated', age: 'updated',
	created: 'created',
};

/** The field names offered by completions, with a description. */
export const SESSION_QUERY_FIELDS: readonly { readonly name: string; readonly description: string; readonly examples: readonly string[] }[] = [
	{ name: '#', description: localize('query.tag', "Has a tag"), examples: ['#agent-host', '-#personal'] },
	{ name: 'priority:', description: localize('query.priority', "Priority P0 (most urgent) to P3, or none"), examples: ['priority:<=p1', 'priority:p2,p3', 'priority:none'] },
	{ name: 'ws:', description: localize('query.workspace', "Workspace (folder) name"), examples: ['ws:vscode'] },
	{ name: 'repo:', description: localize('query.repository', "GitHub repository"), examples: ['repo:microsoft/vscode'] },
	{ name: 'status:', description: localize('query.status', "working, needs-input, done or error"), examples: ['status:needs-input,error'] },
	{ name: 'is:', description: localize('query.is', "needs-me, unread, pinned, archived, quick, working"), examples: ['is:needs-me', 'is:unread', '-is:pinned'] },
	{ name: 'has:', description: localize('query.has', "pr, changes, tags, priority"), examples: ['has:pr', '-has:tags'] },
	{ name: 'pr:', description: localize('query.pr', "Pull request state: open, merged, closed"), examples: ['pr:open'] },
	{ name: 'updated:', description: localize('query.updated', "Last update age, in m, h, d or w"), examples: ['updated:<3d', 'updated:>2w'] },
	{ name: 'created:', description: localize('query.created', "Creation age, in m, h, d or w"), examples: ['created:<1d'] },
	{ name: 'harness:', description: localize('query.harness', "copilot, claude or codex"), examples: ['harness:claude'] },
	{ name: 'env:', description: localize('query.environment', "local, cloud or a remote host"), examples: ['env:cloud'] },
	{ name: 'group:', description: localize('query.group', "Custom group name"), examples: ['group:release'] },
];

const COMPARISON = /^(<=|>=|<|>|=)?(.*)$/;
const DURATION = /^(\d+(?:\.\d+)?)(m|h|d|w)$/;
const DURATION_UNITS: Readonly<Record<string, number>> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

function tokenize(text: string): string[] {
	const tokens: string[] = [];
	const pattern = /(-?[^\s:"]+:"[^"]*")|(-?"[^"]*")|(\S+)/g;
	for (const match of text.matchAll(pattern)) {
		tokens.push(match[0]);
	}
	return tokens;
}

function unquote(value: string): string {
	return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

/** Parses a query; clauses that do not parse are reported in {@link ISessionQuery.errors} and ignored. */
export function parseSessionQuery(text: string): ISessionQuery {
	const alternatives: ISessionQueryClause[][] = [];
	const errors: string[] = [];
	let clauses: ISessionQueryClause[] = [];
	for (const source of tokenize(text.trim())) {
		if (source === 'OR' || source === '|') {
			alternatives.push(clauses);
			clauses = [];
			continue;
		}
		let token = source;
		let negated = false;
		if (token.startsWith('-') && token.length > 1) {
			negated = true;
			token = token.substring(1);
		}
		if (token.startsWith('#')) {
			const values = token.substring(1).split(',').map(value => value.replace(/^#/, '').toLowerCase()).filter(value => value.length > 0);
			if (values.length) {
				clauses.push({ field: 'tag', negated, comparison: '=', values, source });
			} else {
				errors.push(localize('query.emptyTag', "'{0}' names no tag.", source));
			}
			continue;
		}
		const colon = token.indexOf(':');
		const field = colon > 0 ? FIELD_ALIASES[token.substring(0, colon).toLowerCase()] : undefined;
		if (!field) {
			clauses.push({ field: 'text', negated, comparison: '=', values: [unquote(token).toLowerCase()], source });
			continue;
		}
		const [, comparison = '=', rest] = COMPARISON.exec(token.substring(colon + 1)) ?? [];
		const values = unquote(rest ?? '').split(',').map(value => value.trim().toLowerCase()).filter(value => value.length > 0);
		if (!values.length) {
			errors.push(localize('query.emptyValue', "'{0}' has no value.", source));
			continue;
		}
		const error = validateClause(field, comparison as Comparison, values);
		if (error) {
			errors.push(localize('query.invalidClause', "'{0}': {1}", source, error));
			continue;
		}
		clauses.push({ field, negated, comparison: comparison as Comparison, values, source });
	}
	alternatives.push(clauses);
	const nonEmpty = alternatives.filter(alternative => alternative.length > 0);
	return { text, alternatives: nonEmpty.length ? nonEmpty : [[]], errors };
}

function parsePriority(value: string): number | undefined {
	const match = /^p?([0-3])$/.exec(value);
	return match ? Number(match[1]) : undefined;
}

function parseDuration(value: string): number | undefined {
	const match = DURATION.exec(value);
	return match ? Number(match[1]) * DURATION_UNITS[match[2]] : undefined;
}

function validateClause(field: SessionQueryField, comparison: Comparison, values: readonly string[]): string | undefined {
	switch (field) {
		case 'priority':
			if (values.some(value => value !== 'none' && parsePriority(value) === undefined)) {
				return localize('query.invalidPriority', "priorities are p0, p1, p2, p3 or none");
			}
			if (comparison !== '=' && (values.length !== 1 || values[0] === 'none')) {
				return localize('query.invalidPriorityComparison', "compare with one priority, like <=p1");
			}
			return undefined;
		case 'updated':
		case 'created':
			if (values.length !== 1 || parseDuration(values[0]) === undefined) {
				return localize('query.invalidDuration', "use an age like <3d, >2w, <12h or <30m");
			}
			return undefined;
		case 'status':
			return values.every(value => [...SESSION_QUERY_STATUSES, 'draft', 'idle', 'input', 'needsinput', 'completed', 'failed'].includes(value))
				? undefined
				: localize('query.invalidStatus', "statuses are working, needs-input, done and error");
		case 'is':
			return values.every(value => ['unread', 'read', 'pinned', 'archived', 'quick', 'working', 'done', 'needs-me', 'needs-you'].includes(value))
				? undefined
				: localize('query.invalidIs', "use is:needs-me, is:unread, is:pinned, is:archived, is:quick or is:working");
		case 'has':
			return values.every(value => ['pr', 'changes', 'tags', 'tag', 'priority'].includes(value))
				? undefined
				: localize('query.invalidHas', "use has:pr, has:changes, has:tags or has:priority");
		default:
			return comparison === '=' ? undefined : localize('query.noComparison', "this field does not compare");
	}
}

function normalizeStatus(value: string): SessionQueryStatus | 'idle' {
	switch (value) {
		case 'input': case 'needsinput': return 'needs-input';
		case 'completed': case 'idle': return 'done';
		case 'failed': return 'error';
		default: return value as SessionQueryStatus;
	}
}

function compare(actual: number, comparison: Comparison, expected: number): boolean {
	switch (comparison) {
		case '<': return actual < expected;
		case '<=': return actual <= expected;
		case '>': return actual > expected;
		case '>=': return actual >= expected;
		default: return actual === expected;
	}
}

function matchesClause(clause: ISessionQueryClause, facts: ISessionQueryFacts, now: number): boolean {
	const { values, comparison } = clause;
	switch (clause.field) {
		case 'text':
			return facts.title.toLowerCase().includes(values[0]);
		case 'tag':
			return values.some(value => value.endsWith('*')
				? facts.tags.some(tag => tag.startsWith(value.slice(0, -1)))
				: facts.tags.includes(value));
		case 'priority':
			if (comparison === '=') {
				return values.some(value => value === 'none' ? facts.priority === undefined : facts.priority === parsePriority(value));
			}
			// An urgent priority is a small number: `<p2` means P0 or P1, and sessions without a priority never match a comparison.
			return facts.priority !== undefined && compare(facts.priority, comparison, parsePriority(values[0])!);
		case 'workspace':
			return values.some(value => !!facts.workspace && (facts.workspace === value || facts.workspace.includes(value)));
		case 'repository':
			return values.some(value => !!facts.repository && (facts.repository === value || facts.repository.endsWith(`/${value}`)));
		case 'status':
			return values.some(value => normalizeStatus(value) === facts.status);
		case 'is':
			return values.some(value => {
				switch (value) {
					case 'unread': return facts.unread;
					case 'needs-me': case 'needs-you': return facts.needsYou;
					case 'read': return !facts.unread;
					case 'pinned': return facts.pinned;
					case 'archived': return facts.archived;
					case 'quick': return facts.quickChat;
					case 'working': return facts.status === 'working';
					case 'done': return facts.status === 'done';
					default: return false;
				}
			});
		case 'has':
			return values.some(value => {
				switch (value) {
					case 'pr': return facts.pullRequestStates.length > 0;
					case 'changes': return facts.hasChanges;
					case 'tag': case 'tags': return facts.tags.length > 0;
					case 'priority': return facts.priority !== undefined;
					default: return false;
				}
			});
		case 'pr':
			return values.some(value => facts.pullRequestStates.includes(value));
		case 'harness':
			return values.some(value => facts.harness.toLowerCase() === value);
		case 'environment':
			return values.some(value => facts.environment.toLowerCase() === value || facts.environment.toLowerCase().includes(value));
		case 'group':
			return values.some(value => !!facts.group && facts.group.includes(value));
		case 'updated':
		case 'created': {
			const age = now - (clause.field === 'updated' ? facts.updatedAt : facts.createdAt);
			// `updated:<3d` reads "updated less than three days ago".
			return compare(age, comparison === '=' ? '<=' : comparison, parseDuration(values[0])!);
		}
	}
}

/** Whether a session with `facts` matches every clause of one of the alternatives of `query`. An empty query matches every session. */
export function matchesSessionQuery(query: ISessionQuery, facts: ISessionQueryFacts, now: number = Date.now()): boolean {
	return query.alternatives.some(clauses => clauses.every(clause => matchesClause(clause, facts, now) !== clause.negated));
}

/** Whether `query` matches every session. */
export function isEmptySessionQuery(query: ISessionQuery): boolean {
	return query.alternatives.every(clauses => clauses.length === 0);
}

export function formatSessionPriority(priority: number): string {
	return `P${priority}`;
}
