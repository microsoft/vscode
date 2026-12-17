/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable, IObservable } from '../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IAgentsModeService } from '../../../services/agentsMode/common/agentsMode.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { observeOnInAgentsMode } from './agentsModeSettings.js';
import { ChatConfiguration } from './constants.js';

export const IChatViewSessionsListService = createDecorator<IChatViewSessionsListService>('chatViewSessionsListService');

/**
 * Whether the Chat view of a window shows the sessions of the Agents window ({@link ChatConfiguration.ChatViewSessionsListEnabled},
 * and always in Agents mode),
 * and so which local agent host agents the window surfaces.
 */
export interface IChatViewSessionsListService {
	readonly _serviceBrand: undefined;

	/** Whether the Chat view shows the sessions of the Agents window, as its setting and the window's mode change. */
	readonly enabled: IObservable<boolean>;

	/**
	 * Whether the window surfaces every local agent host agent, as the Agents window does: the Agents window, and a local editor
	 * window while its Chat view shows the sessions of the Agents window, so that its list and chats are those of the Agents
	 * window. A remote window never does.
	 */
	readonly surfacesAllLocalAgentHostAgents: IObservable<boolean>;

	/**
	 * Whether the window's session providers list every session and the Sessions list narrows them to the window's scope: while
	 * the Sessions list replaces the Chat view's list, whether or not its workspaces filter is on. Otherwise providers keep listing
	 * only the sessions of the window's folders, as they do in a remote window, whose Chat view keeps its own list.
	 */
	readonly listsAllSessions: IObservable<boolean>;
}

export class ChatViewSessionsListService implements IChatViewSessionsListService {

	declare readonly _serviceBrand: undefined;

	readonly enabled: IObservable<boolean>;
	readonly surfacesAllLocalAgentHostAgents: IObservable<boolean>;
	readonly listsAllSessions: IObservable<boolean>;

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		this.enabled = observeOnInAgentsMode(ChatConfiguration.ChatViewSessionsListEnabled, configurationService, agentsModeService);
		this.surfacesAllLocalAgentHostAgents = environmentService.isSessionsWindow
			? constObservable(true)
			: environmentService.remoteAuthority ? constObservable(false) : this.enabled;
		// Not in remote windows, where the Chat view keeps its own list, which relies on the providers' filtering
		this.listsAllSessions = environmentService.remoteAuthority ? constObservable(false) : this.enabled;
	}
}

registerSingleton(IChatViewSessionsListService, ChatViewSessionsListService, InstantiationType.Delayed);
