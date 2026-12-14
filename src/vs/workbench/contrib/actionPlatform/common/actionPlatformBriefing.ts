/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IProposedContextUpdate } from './actionPlatformTasks.js';
import { estimateTokens, selectContext } from './contextEngine/contextEngine.js';

export { estimateTokens };

export const CONTEXT_UPDATES_FENCE = 'context-updates';

export const DEFAULT_GITFLOW_RULES = [
	'Work only inside this worktree, on its branch. The branch starts from develop.',
	'Never commit on main, master or develop.',
	'Commit with Conventional Commits (feat:, fix:, refactor:, test:, docs:, chore:), one commit per concern.',
	'Never push, open pull requests or merge yourself: Action Studio does it after the tests pass.',
	'Use the action-platform MCP tools to read platform data. Never call its HTTP API directly.',
	'Do not install packages, use the network or touch files outside the worktree. Ask first when you need to: Action Studio shows the request to the developer.',
	'Never ask the developer a question and never wait for an answer: nobody is watching. When information is missing, pick the safest reasonable option yourself, write the assumption in the commit body, and finish the work with the commits. A sibling repository you need is usually next to the parent of this worktree: read it from there.',
	'When the work splits into independent parts (separate files, modules or checks), run them in parallel with subagents, then integrate the results in this worktree and verify them before you finish.',
	'Never print, copy or commit secrets, tokens or the contents of .env files.',
	'Write every issue, issue comment, commit message, branch name and pull request text in English, even when the task is written in another language.',
];

export interface IBriefingTask {
	readonly title: string;
	readonly description: string;
	readonly issue?: { readonly number: number; readonly url: string };
	readonly extraInstruction?: string;
}

export interface IBriefingApp {
	readonly name: string;
	readonly defaultBranch: string;
	readonly path: string;
	readonly branch?: string;
	readonly testCommand?: readonly string[];
}

export interface IBriefingNote {
	readonly id: string;
	readonly title: string;
	readonly body: string;
	readonly selected?: boolean;
}

export interface IBriefingNoteSummary {
	readonly id: string;
	readonly title: string;
	readonly tokens: number;
	readonly included: boolean;
}

export interface IBriefingOptions {
	readonly memory?: string;
}

export interface IBriefing {
	readonly markdown: string;
	readonly tokens: number;
	readonly overBudget: boolean;
	readonly droppedLines: number;
	readonly notes: readonly IBriefingNoteSummary[];
}

const SECRET_PATTERNS: readonly RegExp[] = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
	/\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
	/\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
	/\bglpat-[A-Za-z0-9_-]{20,}\b/,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/,
	/\bsk-(ant-|proj-|live_|test_)?[A-Za-z0-9_-]{20,}\b/,
	/\bAIza[0-9A-Za-z_-]{35}\b/,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
	/\b[A-Za-z0-9_]*(SECRET|TOKEN|secret|token|password|api_?key|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)[A-Za-z0-9_]*\s*[:=]\s*["']?(?=[^\s"'<>]*[0-9A-Z+/_-])[^\s"'<>;,]{8,}/,
	/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i,
];

export function isSecretLine(line: string): boolean {
	return SECRET_PATTERNS.some(pattern => pattern.test(line));
}

export function scrubSecrets(text: string): { text: string; dropped: number } {
	let dropped = 0;
	const lines = text.split('\n').filter(line => {
		if (isSecretLine(line)) {
			dropped++;

			return false;
		}

		return true;
	});

	return { text: lines.join('\n'), dropped };
}

/**
 * Renders task memory as a short section, keeping whole lines while they fit the token budget.
 */
export function memorySection(memory: string | undefined, budget: number): string {
	const kept: string[] = [];
	let tokens = estimateTokens('# Task memory\n\n');

	for (const line of (memory ?? '').split('\n').map(entry => entry.trim()).filter(Boolean)) {
		const cost = estimateTokens(`${line}\n`);

		if (tokens + cost > budget) {
			break;
		}

		kept.push(line);
		tokens += cost;
	}

	return kept.length ? ['# Task memory', '', ...kept].join('\n') : '';
}

export function buildBriefing(task: IBriefingTask, app: IBriefingApp, notes: readonly IBriefingNote[], rules: readonly string[] | undefined, budget: number, options?: IBriefingOptions): IBriefing {
	let droppedLines = 0;
	const clean = (text: string) => {
		const result = scrubSecrets(text);

		droppedLines += result.dropped;

		return result.text.trim();
	};
	const head: string[] = [];

	head.push([
		'# Task',
		'',
		`**${clean(task.title)}**`,
		'',
		clean(task.description),
		...(task.issue ? ['', `Issue: #${task.issue.number} ${task.issue.url}`] : []),
		...(task.extraInstruction?.trim() ? ['', clean(task.extraInstruction)] : []),
	].join('\n'));

	head.push([
		'# App',
		'',
		`- Name: ${app.name}`,
		`- Default branch: ${app.defaultBranch}`,
		`- Path: ${app.path}`,
		...(app.branch ? [`- Branch: ${app.branch}`] : []),
		...(app.testCommand?.length ? [`- Tests: \`${app.testCommand.join(' ')}\``] : []),
	].join('\n'));

	head.push(['# Rules', '', ...(rules?.length ? rules : DEFAULT_GITFLOW_RULES).map(rule => `- ${clean(rule)}`)].join('\n'));

	const memory = memorySection(options?.memory ? clean(options.memory) : undefined, Math.floor(budget / 10));

	if (memory) {
		head.push(memory);
	}

	const contract = [
		'# Output contract',
		'',
		'Work until the change is complete and the tests pass, then commit. When you finish, propose updates to the app Context notes that would help the next agent, in one fenced block:',
		'',
		'```' + CONTEXT_UPDATES_FENCE,
		'[{"kind": "add", "title": "...", "body": "...", "tags": ["..."]}, {"kind": "edit", "entryId": "...", "title": "...", "body": "...", "tags": []}]',
		'```',
		'',
		'Use an empty list when there is nothing worth keeping. Nothing is saved until the developer approves it.',
	].join('\n');
	const compose = (bodies: readonly string[]) => `${[...head, ...(bodies.length ? [['# Context notes', '', bodies.join('\n\n')].join('\n')] : []), contract].join('\n\n')}\n`;
	const candidates = notes.map(note => ({ note, body: `## ${clean(note.title)}\n\n${clean(note.body)}` }));
	const wanted = candidates.filter(candidate => candidate.note.selected !== false);
	let chosen = new Set(wanted.map(candidate => candidate.note.id));

	if (estimateTokens(compose(wanted.map(candidate => candidate.body))) > budget) {
		const room = budget - estimateTokens(compose([])) - estimateTokens('# Context notes\n\n');
		const selection = selectContext(`${task.title}\n${task.description}`, wanted.map(candidate => ({ id: candidate.note.id, text: candidate.body, updatedAt: 0 })), Math.max(0, room), 0);

		chosen = new Set(selection.selected.map(item => item.id));
	}

	const summaries: IBriefingNoteSummary[] = candidates.map(candidate => ({ id: candidate.note.id, title: candidate.note.title, tokens: estimateTokens(candidate.body), included: chosen.has(candidate.note.id) }));
	const markdown = compose(candidates.filter(candidate => chosen.has(candidate.note.id)).map(candidate => candidate.body));
	const tokens = estimateTokens(markdown);

	return { markdown, tokens, overBudget: tokens > budget, droppedLines, notes: summaries };
}

export function parseContextUpdates(text: string): IProposedContextUpdate[] {
	const fence = new RegExp('```\\s*' + CONTEXT_UPDATES_FENCE + '\\s*\\n(?<body>[\\s\\S]*?)```', 'g');
	let last: string | undefined;

	for (const match of text.matchAll(fence)) {
		last = match.groups?.body;
	}

	if (last === undefined) {
		return [];
	}

	let data: unknown;

	try {
		data = JSON.parse(last.trim() || '[]');
	} catch {
		try {
			data = JSON.parse(last.trim().replace(/,\s*([\]}])/g, '$1'));
		} catch {
			return [];
		}
	}

	const items = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : [];
	const updates: IProposedContextUpdate[] = [];

	for (const item of items) {
		if (!item || typeof item !== 'object') {
			continue;
		}

		const record = item as Record<string, unknown>;
		const title = typeof record.title === 'string' ? record.title.trim() : '';
		const body = typeof record.body === 'string' ? scrubSecrets(record.body).text.trim() : '';
		const entryId = typeof record.entryId === 'string' && record.entryId ? record.entryId : typeof record.entry_id === 'string' && record.entry_id ? record.entry_id : undefined;
		const kind = record.kind === 'edit' && entryId ? 'edit' : 'add';
		const tags = Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).map(tag => tag.trim()) : [];

		if (!title || !body) {
			continue;
		}

		updates.push(kind === 'edit' ? { kind, entryId, title, body, tags } : { kind, title, body, tags });
	}

	return updates;
}

export function contextUpdateRequest(update: IProposedContextUpdate, projectId: string, appId: string): { method: 'POST' | 'PATCH'; path: string; body: { title: string; body: string; tags: readonly string[] } } {
	const base = `/api/v1/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appId)}/context`;
	const body = { title: update.title, body: update.body, tags: update.tags };

	return update.kind === 'edit' && update.entryId
		? { method: 'PATCH', path: `${base}/${encodeURIComponent(update.entryId)}`, body }
		: { method: 'POST', path: base, body };
}
