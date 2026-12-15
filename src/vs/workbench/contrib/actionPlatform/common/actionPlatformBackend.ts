/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { stringHash } from '../../../../base/common/hash.js';
import { IActionPlatformMe } from './actionPlatform.js';
import { IActionPlatformContextEntries, IActionPlatformContextEntry } from './actionPlatformContextEntries.js';
import { IActionPlatformPipelineRun } from './actionPlatformPipelines.js';
import {
	folderSegment,
	IActionPlatformAppInProject,
	IActionPlatformAppView,
	IActionPlatformOrganizationRow,
	IActionPlatformProjectRow,
	IWorkspaceAppRef,
} from './actionPlatformWorkspaces.js';

/**
 * Where Action Studio reads its organizations, projects and apps: a hosted server or this machine.
 */
export type PlatformMode = 'remote' | 'local';

export const ACTION_PLATFORM_MODE_KEY = 'actionPlatform.mode';

export const ACTION_PLATFORM_LOCAL_MODE_CONTEXT = 'actionPlatform.localMode';

export const LOCAL_APPS_FILENAME = 'localApps.json';

export const LOCAL_CONTEXT_FOLDER: readonly string[] = ['.action-platform', 'context'];

export const DEFAULT_LOCAL_GROUP = 'Local';

export const LOCAL_ORGANIZATION: IActionPlatformOrganizationRow = { id: 'local', name: 'Local', slug: 'local', role: 'owner' };

/**
 * A note written to an app's context.
 */
export interface IContextNoteInput {
	readonly title: string;
	readonly body: string;
	readonly tags: readonly string[];
}

/**
 * What the UI and the task engine need from Action Platform, whatever serves it. Issues come from gh in both modes.
 */
export interface IPlatformBackend {
	readonly mode: PlatformMode;
	identity(token: CancellationToken): Promise<IActionPlatformMe | undefined>;
	organizations(token: CancellationToken): Promise<IActionPlatformOrganizationRow[]>;
	projects(organizationId: string, token: CancellationToken): Promise<IActionPlatformProjectRow[]>;
	appView(ref: IWorkspaceAppRef, token: CancellationToken): Promise<IActionPlatformAppView>;
	contextNotes(ref: IWorkspaceAppRef, token: CancellationToken): Promise<IActionPlatformContextEntries>;
	saveContextNote(ref: IWorkspaceAppRef, id: string | undefined, note: IContextNoteInput, token: CancellationToken): Promise<IActionPlatformContextEntry>;
	deleteContextNote(ref: IWorkspaceAppRef, id: string, token: CancellationToken): Promise<void>;
}

/**
 * A folder added to local mode.
 */
export interface ILocalApp {
	readonly path: string;
	readonly name: string;
	readonly group: string;
	readonly url?: string;
	readonly defaultBranch?: string;
}

/**
 * What the current mode lets the user do.
 */
export interface IBackendAccess {
	readonly connected: boolean;
	readonly canWrite: boolean;
	readonly scopes: readonly string[];
}

export const LOCAL_SCOPES: readonly string[] = ['read', 'write'];

export function backendAccess(mode: PlatformMode, session: { readonly scopes: readonly string[] } | undefined): IBackendAccess {
	if (mode === 'local') {
		return { connected: true, canWrite: true, scopes: LOCAL_SCOPES };
	}

	const scopes = session?.scopes ?? [];

	return { connected: !!session, canWrite: scopes.includes('write'), scopes };
}

export function parsePlatformMode(raw: string | undefined): PlatformMode {
	return raw === 'local' ? 'local' : 'remote';
}

export function remoteAppPath(ref: IWorkspaceAppRef): string {
	return `/api/v1/projects/${encodeURIComponent(ref.project.id)}/apps/${encodeURIComponent(ref.app.id)}`;
}

export function localAppId(path: string): string {
	return `local-${(stringHash(path, 0) >>> 0).toString(16)}`;
}

export function localProjectId(group: string): string {
	return `local-${folderSegment(group).toLowerCase()}`;
}

/**
 * Reads the stored local app list, dropping malformed entries and duplicate paths.
 */
export function parseLocalApps(data: unknown): ILocalApp[] {
	const items = data && typeof data === 'object' && Array.isArray((data as { apps?: unknown }).apps) ? (data as { apps: unknown[] }).apps : [];
	const seen = new Set<string>();
	const apps: ILocalApp[] = [];

	for (const item of items) {
		if (!item || typeof item !== 'object') {
			continue;
		}

		const { path, name, group, url, defaultBranch } = item as Record<string, unknown>;

		if (typeof path !== 'string' || !path || seen.has(path)) {
			continue;
		}

		seen.add(path);
		apps.push({
			path,
			name: typeof name === 'string' && name.trim() ? name.trim() : basename(path),
			group: typeof group === 'string' && group.trim() ? group.trim() : DEFAULT_LOCAL_GROUP,
			url: typeof url === 'string' && url ? url : undefined,
			defaultBranch: typeof defaultBranch === 'string' && defaultBranch ? defaultBranch : undefined,
		});
	}

	return apps;
}

export function serializeLocalApps(apps: readonly ILocalApp[]): { version: number; apps: readonly ILocalApp[] } {
	return { version: 1, apps };
}

/**
 * Groups local apps into one synthetic project per group, sorted by name.
 */
export function localProjects(apps: readonly ILocalApp[]): IActionPlatformProjectRow[] {
	const groups = new Map<string, IActionPlatformAppInProject[]>();

	for (const app of apps) {
		const list = groups.get(app.group) ?? [];

		list.push({ id: localAppId(app.path), name: app.name, url: app.url, default_branch: app.defaultBranch, path: app.path });
		groups.set(app.group, list);
	}

	return [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([group, list]) => ({
			id: localProjectId(group),
			name: group,
			slug: folderSegment(group).toLowerCase(),
			apps: list.sort((a, b) => a.name.localeCompare(b.name)),
		}));
}

/**
 * The `[project] name` of a platform.toml, or the folder name when there is none.
 */
export function localAppName(platformToml: string | undefined, folder: string): string {
	let section = '';

	for (const line of (platformToml ?? '').split(/\r?\n/)) {
		const header = /^\s*\[\[?(?<name>[^\]]+)\]\]?\s*$/.exec(line);

		if (header?.groups) {
			section = header.groups.name.trim();
			continue;
		}

		const value = /^\s*name\s*=\s*["'](?<value>[^"']+)["']/.exec(line);

		if (value?.groups && (section === 'project' || section === '')) {
			return value.groups.value.trim();
		}
	}

	return basename(folder);
}

/**
 * The branch name from `git symbolic-ref refs/remotes/origin/HEAD`.
 */
export function defaultBranchFrom(output: string): string | undefined {
	const branch = output.trim().replace(/^refs\/remotes\/origin\//, '');

	return branch && !branch.includes(' ') ? branch : undefined;
}

/**
 * Reads a context note file written by `contextDocument`: `# title`, an optional line of backticked tags, then the body.
 */
export function parseContextFile(fileName: string, text: string, updatedAt: string): IActionPlatformContextEntry {
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	let index = 0;
	let title = fileName.replace(/\.md$/i, '');
	let tags: string[] = [];

	while (index < lines.length && !lines[index].trim()) {
		index++;
	}

	const heading = /^#\s+(?<title>.+)$/.exec(lines[index] ?? '');

	if (heading?.groups) {
		title = heading.groups.title.trim();
		index++;

		while (index < lines.length && !lines[index].trim()) {
			index++;
		}

		const tagLine = lines[index] ?? '';

		if (/^(`[^`]+`\s*)+$/.test(tagLine.trim())) {
			tags = [...tagLine.matchAll(/`(?<tag>[^`]+)`/g)].map(match => match.groups!.tag);
			index++;
		}
	}

	return { id: fileName, title, body: lines.slice(index).join('\n').trim(), tags, updated_at: updatedAt };
}

/**
 * A free file name for a note titled `title`, never one of `taken`.
 */
export function contextFileName(title: string, taken: ReadonlySet<string>): string {
	const stem = folderSegment(title.toLowerCase()).slice(0, 60) || 'note';
	let name = `${stem}.md`;

	for (let i = 2; taken.has(name); i++) {
		name = `${stem}-${i}.md`;
	}

	return name;
}

export function isContextFileName(name: string): boolean {
	return /^[^/\\]+\.md$/i.test(name) && name !== '.md';
}

/**
 * The gh arguments listing the workflow runs of a branch.
 */
export function ghRunsArgv(branch: string): string[] {
	return ['gh', 'run', 'list', '--branch', branch, '--limit', '20', '--json', 'databaseId,status,conclusion,headSha,headBranch,createdAt,url,name,event'];
}

/**
 * Maps `gh run list --json` output to pipeline runs; a completed run takes its conclusion as status.
 */
export function parseGhRuns(output: string): IActionPlatformPipelineRun[] {
	let data: unknown;

	try {
		data = JSON.parse(output.trim() || '[]');
	} catch {
		return [];
	}

	if (!Array.isArray(data)) {
		return [];
	}

	return data.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).databaseId === 'number').map(item => {
		const status = String(item.status ?? '');
		const conclusion = typeof item.conclusion === 'string' && item.conclusion ? item.conclusion : undefined;

		return {
			job: 'github',
			number: item.databaseId as number,
			status: status === 'completed' && conclusion ? conclusion : status,
			name: typeof item.name === 'string' ? item.name : null,
			url: typeof item.url === 'string' ? item.url : null,
			branch: typeof item.headBranch === 'string' ? item.headBranch : null,
			sha: typeof item.headSha === 'string' ? item.headSha : null,
			trigger: typeof item.event === 'string' ? item.event : null,
			started_at: typeof item.createdAt === 'string' ? item.createdAt : null,
		};
	});
}

export const GH_WORKFLOWS_ARGV: readonly string[] = ['gh', 'workflow', 'list', '--all', '--json', 'id'];

/**
 * Whether `gh workflow list --json id` printed any workflow; undefined when the output cannot be read.
 */
export function hasGhWorkflows(output: string): boolean | undefined {
	try {
		const data: unknown = JSON.parse(output.trim() || '[]');

		return Array.isArray(data) ? data.length > 0 : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The issue `gh issue create` printed, read from the last issue url of its output.
 */
export function parseCreatedIssue(output: string): { number: number; url: string } | undefined {
	const matches = [...output.matchAll(/https?:\/\/\S+\/issues\/(?<number>\d+)/g)];
	const last = matches.at(-1);

	return last?.groups ? { number: Number(last.groups.number), url: last[0] } : undefined;
}

function basename(path: string): string {
	return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}
