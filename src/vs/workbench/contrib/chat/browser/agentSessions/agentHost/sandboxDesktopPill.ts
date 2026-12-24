/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toAction } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { derived, IObservable } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { getAgentHostSessionResource } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ISessionPortsService, OPEN_SANDBOX_DESKTOP_COMMAND_ID, supportsSessionDesktopPreview } from '../../../../../services/sessions/common/sessionPorts.js';
import { createChatInputPillSource, IChatInputPillSource } from '../../chatInputPills.js';

export class SandboxDesktopPill {
	readonly source: IObservable<IChatInputPillSource | undefined>;

	constructor(
		chat: IObservable<URI | undefined>,
		@ISessionPortsService portsService: ISessionPortsService,
		@ICommandService commandService: ICommandService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IChatEntitlementService entitlementService: IChatEntitlementService,
	) {
		this.source = derived(this, reader => {
			const resource = chat.read(reader);
			if (!resource || environmentService.isSessionsWindow || entitlementService.sentimentObs.read(reader).hidden) {
				return undefined;
			}
			const session = getAgentHostSessionResource(resource);
			const ports = portsService.getPorts(session, reader);
			if (!ports || !supportsSessionDesktopPreview(ports, reader)) {
				return undefined;
			}
			return createChatInputPillSource({
				action: toAction({
					id: OPEN_SANDBOX_DESKTOP_COMMAND_ID,
					label: localize('sandboxDesktopPill.label', "Desktop"),
					class: ThemeIcon.asClassName(Codicon.vm),
					tooltip: localize('sandboxDesktopPill.open', "Open Sandbox Desktop"),
					run: () => commandService.executeCommand(OPEN_SANDBOX_DESKTOP_COMMAND_ID, session, ports.id),
				})
			});
		});
	}
}
