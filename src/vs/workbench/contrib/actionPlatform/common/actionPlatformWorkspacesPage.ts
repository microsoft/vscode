/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ACTION_PLATFORM_DEFAULT_ROOT, AppSyncStatus, folderSegment, IActionPlatformOrganizationRow } from './actionPlatformWorkspaces.js';

export const enum WorkspaceFilter {
	All = 'all',
	Cloned = 'cloned',
	NotCloned = 'notCloned',
	Behind = 'behind',
}

export const enum SelectionState {
	None = 'none',
	Some = 'some',
	All = 'all',
}

export const enum AppAction {
	Clone = 'clone',
	Pull = 'pull',
	Open = 'open',
	Busy = 'busy',
}

export interface IPageApp {
	readonly key: string;
	readonly name: string;
	readonly status: AppSyncStatus;
}

export function isCloned(status: AppSyncStatus): boolean {
	return status === AppSyncStatus.Synced || status === AppSyncStatus.Behind;
}

export function matchesFilter(status: AppSyncStatus, filter: WorkspaceFilter): boolean {
	switch (filter) {
		case WorkspaceFilter.All: return true;
		case WorkspaceFilter.Cloned: return isCloned(status);
		case WorkspaceFilter.NotCloned: return status === AppSyncStatus.NotCloned;
		case WorkspaceFilter.Behind: return status === AppSyncStatus.Behind;
	}
}

export function visibleApps<T extends IPageApp>(apps: readonly T[], projectName: string, query: string, filter: WorkspaceFilter): T[] {
	const needle = query.trim().toLowerCase();

	return apps.filter(app => matchesFilter(app.status, filter) && (!needle || app.name.toLowerCase().includes(needle) || projectName.toLowerCase().includes(needle)));
}

export function selectionState(keys: readonly string[], isSelected: (key: string) => boolean): SelectionState {
	const picked = keys.filter(isSelected).length;

	if (!picked) {
		return SelectionState.None;
	}

	return picked === keys.length ? SelectionState.All : SelectionState.Some;
}

export function toggledSelection(state: SelectionState): boolean {
	return state !== SelectionState.All;
}

export function clonedCount(apps: readonly IPageApp[]): number {
	return apps.filter(app => isCloned(app.status)).length;
}

export function appAction(status: AppSyncStatus): AppAction {
	switch (status) {
		case AppSyncStatus.NotCloned: return AppAction.Clone;
		case AppSyncStatus.Behind: return AppAction.Pull;
		case AppSyncStatus.Syncing: return AppAction.Busy;
		case AppSyncStatus.Synced: return AppAction.Open;
	}
}

export function syncProgress(done: number, total: number): number {
	if (total <= 0) {
		return 0;
	}

	return Math.round(Math.min(done, total) / total * 100);
}

export function initials(name: string): string {
	const words = name.trim().split(/[\s._-]+/).filter(Boolean);

	if (!words.length) {
		return '?';
	}

	const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);

	return letters.toUpperCase();
}

export function organizationRootLabel(root: string | undefined, organization: IActionPlatformOrganizationRow): string {
	const base = ((root ?? '').trim() || ACTION_PLATFORM_DEFAULT_ROOT).replace(/\/+$/, '');

	return `${base}/${folderSegment(organization.slug || organization.name)}`;
}
