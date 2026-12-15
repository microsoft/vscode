/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IActionPlatformGitStatus } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';

export const enum ActionPlatformWorkspaceSettings {
	Root = 'actionPlatform.workspaceRoot',
	SyncOnOpen = 'actionPlatform.sync.onOpen',
	SyncNewApps = 'actionPlatform.sync.newApps',
	RefreshInterval = 'actionPlatform.sync.refreshInterval',
	MultiRoot = 'actionPlatform.workspace.multiRoot',
	IncludeArchived = 'actionPlatform.workspace.includeArchived',
}

export const ACTION_PLATFORM_DEFAULT_ROOT = '~/ActionStudio';

export interface IActionPlatformOrganizationRow {
	readonly id: string;
	readonly name: string;
	readonly slug: string;
	readonly role?: string | null;
}

export interface IActionPlatformAppInProject {
	readonly id: string;
	readonly name: string;
	readonly registry_id?: string;
	readonly tearing_down?: boolean;
	readonly archived?: boolean;
	readonly ci?: string | null;
	readonly url?: string;
	readonly default_branch?: string;
	readonly path?: string;
}

export interface IActionPlatformProjectRow {
	readonly id: string;
	readonly name: string;
	readonly slug: string;
	readonly team?: { readonly id: string; readonly name: string } | null;
	readonly apps: readonly IActionPlatformAppInProject[];
	readonly tearing_down?: boolean;
}

export interface IActionPlatformAppView {
	readonly detail: { readonly url: string; readonly default_branch?: string; readonly branch?: string };
}

export const enum AppSyncStatus {
	NotCloned = 'notCloned',
	Synced = 'synced',
	Behind = 'behind',
	Syncing = 'syncing',
}

export interface IWorkspaceAppRef {
	readonly organization: IActionPlatformOrganizationRow;
	readonly project: IActionPlatformProjectRow;
	readonly app: IActionPlatformAppInProject;
}

export function appKey(organizationId: string, projectId: string, appId: string): string {
	return `${organizationId}/${projectId}/${appId}`;
}

export function folderSegment(value: string): string {
	const cleaned = value.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');

	if (!cleaned || cleaned === '.' || cleaned === '..') {
		return '_';
	}

	return cleaned;
}

export function appFolderSegments(ref: IWorkspaceAppRef): string[] {
	return [
		folderSegment(ref.organization.slug || ref.organization.name),
		folderSegment(ref.project.slug || ref.project.name),
		folderSegment(ref.app.name)
	];
}

export function expandRoot(value: string | undefined, home: string): string {
	const root = (value ?? '').trim() || ACTION_PLATFORM_DEFAULT_ROOT;
	const expanded = root === '~' || root.startsWith('~/') ? `${home.replace(/\/+$/, '')}${root.slice(1)}` : root;

	return expanded.replace(/\/+$/, '') || '/';
}

export function syncStatusOf(git: IActionPlatformGitStatus | undefined, busy: boolean): AppSyncStatus {
	if (busy) {
		return AppSyncStatus.Syncing;
	}

	if (!git?.repository) {
		return AppSyncStatus.NotCloned;
	}

	return git.behind > 0 ? AppSyncStatus.Behind : AppSyncStatus.Synced;
}

export function visibleOrganizations(rows: readonly IActionPlatformOrganizationRow[], tokenOrganization: { readonly id: string } | null | undefined): IActionPlatformOrganizationRow[] {
	if (!tokenOrganization) {
		return [...rows];
	}

	return rows.filter(row => row.id === tokenOrganization.id);
}

export function newAppKeys(current: readonly string[], known: ReadonlySet<string>): string[] {
	if (!known.size) {
		return [];
	}

	return current.filter(key => !known.has(key));
}
