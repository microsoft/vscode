/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AppSyncStatus } from '../../common/actionPlatformWorkspaces.js';
import {
	appAction,
	clonedCount,
	initials,
	IPageApp,
	organizationRootLabel,
	selectionState,
	syncProgress,
	toggledSelection,
	visibleApps,
	WorkspaceFilter,
} from '../../common/actionPlatformWorkspacesPage.js';

suite('ActionPlatform workspaces page', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const apps: IPageApp[] = [
		{ key: 'a1', name: 'api-gateway', status: AppSyncStatus.Synced },
		{ key: 'a2', name: 'billing-service', status: AppSyncStatus.Behind },
		{ key: 'a3', name: 'Web-Dashboard', status: AppSyncStatus.Syncing },
		{ key: 'a4', name: 'worker-queue', status: AppSyncStatus.NotCloned },
	];
	const keys = (list: IPageApp[]) => list.map(app => app.key);

	test('filters apps by status and by app or project name', () => {
		assert.deepStrictEqual({
			all: keys(visibleApps(apps, 'core', '', WorkspaceFilter.All)),
			cloned: keys(visibleApps(apps, 'core', '', WorkspaceFilter.Cloned)),
			notCloned: keys(visibleApps(apps, 'core', '', WorkspaceFilter.NotCloned)),
			behind: keys(visibleApps(apps, 'core', '', WorkspaceFilter.Behind)),
			byApp: keys(visibleApps(apps, 'core', ' DASH ', WorkspaceFilter.All)),
			byProject: keys(visibleApps(apps, 'Core', 'cor', WorkspaceFilter.Cloned)),
			none: keys(visibleApps(apps, 'core', 'mobile', WorkspaceFilter.All)),
		}, {
			all: ['a1', 'a2', 'a3', 'a4'],
			cloned: ['a1', 'a2'],
			notCloned: ['a4'],
			behind: ['a2'],
			byApp: ['a3'],
			byProject: ['a1', 'a2'],
			none: [],
		});
	});

	test('computes the tri-state selection and what a click sets', () => {
		const picked = new Set(['a1', 'a2']);
		const isSelected = (key: string) => picked.has(key);
		const states = [selectionState([], isSelected), selectionState(['a3'], isSelected), selectionState(['a1', 'a3'], isSelected), selectionState(['a1', 'a2'], isSelected)];

		assert.deepStrictEqual({ states, toggled: states.map(toggledSelection) }, {
			states: ['none', 'none', 'some', 'all'],
			toggled: [true, true, true, false],
		});
	});

	test('summarizes clones, actions, progress, initials and root', () => {
		const organization = { id: 'o1', name: 'Acme Labs', slug: 'acme labs' };

		assert.deepStrictEqual({
			cloned: clonedCount(apps),
			actions: apps.map(app => appAction(app.status)),
			progress: [syncProgress(0, 0), syncProgress(1, 3), syncProgress(5, 4)],
			initials: [initials('Acme Labs'), initials('personal'), initials('northwind-studio'), initials(' ')],
			roots: [organizationRootLabel(undefined, organization), organizationRootLabel('/srv/apps/', { ...organization, slug: '' })],
		}, {
			cloned: 2,
			actions: ['open', 'pull', 'busy', 'clone'],
			progress: [0, 33, 100],
			initials: ['AL', 'PE', 'NS', '?'],
			roots: ['~/ActionStudio/acme-labs', '/srv/apps/Acme-Labs'],
		});
	});
});
