/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation, WindowEnablement } from '../../../../../workbench/common/views.js';
import { HISTORY_VIEW_PANE_ID, REPOSITORIES_VIEW_PANE_ID, VIEW_PANE_ID, VIEWLET_ID } from '../../../../../workbench/contrib/scm/common/scm.js';
import { SESSIONS_SCM_CONTAINER_ID } from '../../browser/scm.contribution.js';

suite('Sessions Source Control view', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const containers = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry);
	const views = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);

	test('registers one Source Control container in the Secondary Side Bar for the Agents window only', () => {
		const container = containers.get(SESSIONS_SCM_CONTAINER_ID)!;
		assert.ok(container);
		assert.strictEqual(containers.getViewContainerLocation(container), ViewContainerLocation.AuxiliaryBar);
		assert.strictEqual(container.windowEnablement, WindowEnablement.Sessions);
		assert.strictEqual(container.hideIfEmpty, true);
	});

	test('moves the workbench Source Control views into the container', () => {
		const container = containers.get(SESSIONS_SCM_CONTAINER_ID)!;
		const ids = views.getViews(container).map(v => v.id).sort();
		assert.deepStrictEqual(ids, [HISTORY_VIEW_PANE_ID, REPOSITORIES_VIEW_PANE_ID, VIEW_PANE_ID].sort());
	});

	test('enables the moved views in the Agents window, which hides views without windowEnablement', () => {
		const container = containers.get(SESSIONS_SCM_CONTAINER_ID)!;
		for (const view of views.getViews(container)) {
			assert.strictEqual(view.windowEnablement, WindowEnablement.Sessions, view.id);
		}
	});

	test('leaves the workbench Sidebar container without views, so the standard window does not gain a second copy', () => {
		const workbenchContainer = containers.get(VIEWLET_ID)!;
		assert.ok(workbenchContainer);
		assert.deepStrictEqual(views.getViews(workbenchContainer), []);
	});
});
