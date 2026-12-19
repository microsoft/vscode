/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The workbench Source Control contribution registers the SCM configuration, commands and views.
// The views go into a Sidebar container that the Agents window does not show, so they move below.
import '../../../../workbench/contrib/scm/browser/scm.contribution.js';

import { Codicon } from '../../../../base/common/codicons.js';
import { localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../../workbench/browser/parts/views/viewPaneContainer.js';
import { IViewContainersRegistry, IViewsRegistry, ViewContainerLocation, Extensions as ViewContainerExtensions, WindowEnablement } from '../../../../workbench/common/views.js';
import { VIEWLET_ID } from '../../../../workbench/contrib/scm/common/scm.js';

export const SESSIONS_SCM_CONTAINER_ID = 'workbench.view.sessions.scm';

const scmViewIcon = registerIcon('sessions-scm-view-icon', Codicon.sourceControl, localize2('sessionsScmViewIcon', 'View icon of the Source Control view in the Agents window.').value);

const viewContainerRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

const scmViewContainer = viewContainerRegistry.registerViewContainer({
	id: SESSIONS_SCM_CONTAINER_ID,
	title: localize2('sessionsScm', "Source Control"),
	icon: scmViewIcon,
	order: 12,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [SESSIONS_SCM_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: false }]),
	storageId: SESSIONS_SCM_CONTAINER_ID,
	hideIfEmpty: true,
	windowEnablement: WindowEnablement.Sessions,
}, ViewContainerLocation.AuxiliaryBar);

const workbenchScmContainer = viewContainerRegistry.get(VIEWLET_ID);
if (workbenchScmContainer) {
	const scmViews = viewsRegistry.getViews(workbenchScmContainer).slice();
	viewsRegistry.deregisterViews(scmViews, workbenchScmContainer);
	// The workbench descriptors carry no windowEnablement, so the Agents window would treat them as disabled.
	viewsRegistry.registerViews(scmViews.map(view => ({ ...view, windowEnablement: WindowEnablement.Sessions })), scmViewContainer);
}
