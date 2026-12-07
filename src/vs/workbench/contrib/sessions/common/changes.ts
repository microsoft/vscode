/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IObservable, observableFromEvent } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

export const CHANGES_VIEW_ID = 'workbench.view.agentSessions.changes';
export const CHANGES_VIEW_CONTAINER_ID = 'workbench.view.agentSessions.changesContainer';
export const CreatePullRequestFocusedContext = new RawContextKey<boolean>('sessions.createPullRequestFocused', false);

/**
 * Whether the Changes editor shows the changed files list beside its diffs. It is off by default. A host turns it on for
 * the Changes editors it shows by setting this key in its own scoped context key service, such as the one of an editor
 * part (a window) or of an editor group, which the editors inherit.
 */
export const SessionChangesEditorFileListContext = new RawContextKey<boolean>('sessionChangesEditorFileList', false, localize('sessionChangesEditorFileList', "Whether the Changes editor shows the changed files list beside its diffs"));

/**
 * Command id that opens the session's multi-file diff (Changes) editor, revealing
 * the (possibly hidden) editor area. Defined here (cycle-free common) so both the
 * action (`changesActions.ts`) and the header surfaces (`changesView.ts`) can
 * reference it without creating an import cycle.
 */
export const VIEW_SESSION_CHANGES_COMMAND_ID = 'workbench.agentSessions.action.viewChanges';

/**
 * Setting key that controls whether clicking a file in the Changes view opens a
 * single file diff editor instead of the multi file diff editor.
 *
 * This setting is registered (and only meaningful) in the Agents app.
 */
export const SESSIONS_CHANGES_OPEN_SINGLE_FILE_DIFF_SETTING = 'sessions.changes.openSingleFileDiff';
export const SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING = 'sessions.changes.testFilePatterns';

/** Glob patterns of the test files of popular ecosystems, keyed like `files.exclude`. */
export const DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS: Readonly<Record<string, boolean>> = {
	'**/{test,tests,__tests__,Tests}/**': true,
	'**/*.{test,spec}.*': true,
	'**/{test_*,*_test,conftest}.py': true,
	'**/*_test.{go,rs,c,cc,cpp}': true,
	'**/*_{spec,test}.rb': true,
	'**/*.Tests/**': true,
	'**/*{Test,Tests}.{cs,java,kt,php,swift}': true,
};

const sessionsChangesTestFilesSeparatedStorageKey = 'sessions.changes.testFilesSeparated';

export const SessionChangesTestFilesSeparatedContext = new RawContextKey<boolean>('sessions.changesTestFilesSeparated', false, localize('sessionChangesTestFilesSeparated', "Whether the Changes view shows test files in their own section"));

export function observableSessionChangesTestFilesSeparated(owner: object, storageService: IStorageService, store: DisposableStore): IObservable<boolean> {
	return observableFromEvent(
		owner,
		storageService.onDidChangeValue(StorageScope.PROFILE, sessionsChangesTestFilesSeparatedStorageKey, store),
		() => storageService.getBoolean(sessionsChangesTestFilesSeparatedStorageKey, StorageScope.PROFILE, false),
	);
}

export function toggleSessionChangesTestFilesSeparated(storageService: IStorageService): void {
	if (storageService.getBoolean(sessionsChangesTestFilesSeparatedStorageKey, StorageScope.PROFILE, false)) {
		storageService.remove(sessionsChangesTestFilesSeparatedStorageKey, StorageScope.PROFILE);
	} else {
		storageService.store(sessionsChangesTestFilesSeparatedStorageKey, true, StorageScope.PROFILE, StorageTarget.USER);
	}
}

export function getSessionChangesFileCountLabel(changeCount: number): string {
	return changeCount === 1
		? localize('sessionChangesEditor.oneChangedFile', "1 file")
		: localize('sessionChangesEditor.changedFiles', "{0} files", changeCount);
}

export const enum ChangesViewMode {
	List = 'list',
	Tree = 'tree'
}

export const enum IsolationMode {
	Workspace = 'workspace',
	Worktree = 'worktree'
}

export const ChangesContextKeys = {
	ChangeKind: new RawContextKey<'root' | 'folder' | 'file'>('sessions.changeKind', 'file'),
	VersionMode: new RawContextKey<string>('sessions.changesVersionMode', ''),
	ViewMode: new RawContextKey<ChangesViewMode>('sessions.changesViewMode', ChangesViewMode.List)
};

export const ActiveSessionContextKeys = {
	IsolationMode: new RawContextKey<IsolationMode>('sessions.isolationMode', IsolationMode.Workspace),
	HasChanges: new RawContextKey<boolean>('sessions.hasChanges', false),
	HasGitRepository: new RawContextKey<boolean>('sessions.hasGitRepository', true),
	HasUpstream: new RawContextKey<boolean>('sessions.hasUpstream', false),
	HasIncomingChanges: new RawContextKey<boolean>('sessions.hasIncomingChanges', false),
	HasOutgoingChanges: new RawContextKey<boolean>('sessions.hasOutgoingChanges', false),
	HasUncommittedChanges: new RawContextKey<boolean>('sessions.hasUncommittedChanges', true),
	HasBranchChanges: new RawContextKey<boolean>('sessions.hasBranchChanges', false),
	IsMergeBaseBranchProtected: new RawContextKey<boolean>('sessions.isMergeBaseBranchProtected', false),
	HasGitHubRemote: new RawContextKey<boolean>('sessions.hasGitHubRemote', false),
	HasPullRequest: new RawContextKey<boolean>('sessions.hasPullRequest', false),
	HasGitOperationInProgress: new RawContextKey<boolean>('sessions.hasGitOperationInProgress', false),
	HasOpenPullRequest: new RawContextKey<boolean>('sessions.hasOpenPullRequest', false),
};
