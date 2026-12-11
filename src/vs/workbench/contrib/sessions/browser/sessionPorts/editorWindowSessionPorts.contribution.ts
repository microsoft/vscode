/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './sessionPorts.contribution.js';
import { localize2 } from '../../../../../nls.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType } from '../../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation, WindowEnablement } from '../../../../common/views.js';
import { portsViewIcon } from '../../../remote/browser/remoteIcons.js';
import { ISessionPortsService } from '../../../../services/sessions/common/sessionPorts.js';
import { SESSION_PORTS_VIEW_ID, SessionPortsAvailable } from '../../common/sessionPorts.js';
import { registerEditorWindowSessionsSingleton } from '../editorWindow/editorWindowSessionsServices.js';
import { FocusedChatSessionPortsService } from './sessionPortsService.js';
import { SessionPortsView } from './sessionPortsView.js';

registerEditorWindowSessionsSingleton(ISessionPortsService, FocusedChatSessionPortsService, InstantiationType.Delayed);

// Kept apart from core's Ports panel, which lists the ports of the machine the window is connected to, not of the sandbox a chat runs in.
const SESSION_PORTS_CONTAINER_ID = 'workbench.panel.sessionPortsContainer';

const portsViewContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer({
	id: SESSION_PORTS_CONTAINER_ID,
	title: localize2('editorSessionPorts.containerTitle', "Agent Ports"),
	icon: portsViewIcon,
	order: 6,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [SESSION_PORTS_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: SESSION_PORTS_CONTAINER_ID,
	hideIfEmpty: true,
	windowEnablement: WindowEnablement.Editor,
}, ViewContainerLocation.Panel, { doNotRegisterOpenCommand: true });

Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry).registerViews([{
	id: SESSION_PORTS_VIEW_ID,
	name: localize2('editorSessionPorts.viewName', "Agent Ports"),
	containerIcon: portsViewIcon,
	ctorDescriptor: new SyncDescriptor(SessionPortsView),
	canToggleVisibility: false,
	canMoveView: true,
	when: SessionPortsAvailable,
	windowEnablement: WindowEnablement.Editor,
}], portsViewContainer);
