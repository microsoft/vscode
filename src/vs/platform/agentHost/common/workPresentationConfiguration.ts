/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../nls.js';
import { ConfigurationScope, IConfigurationPropertySchema } from '../../configuration/common/configurationRegistry.js';
import { AgentHostWorkPresentationConfigKey } from './agentHostSchema.js';

/** Turns on the `present_work` tool and the rendering of its presentations in the Agents window. */
export const WorkPresentationSettingId = 'chat.workPresentation.enabled';

export const workPresentationConfigurationProperties = {
	[WorkPresentationSettingId]: {
		type: 'boolean',
		markdownDescription: nls.localize('chat.workPresentation.enabled', "When enabled, agents in the Agents window can end a task with a presentation of their work: a short summary with recordings, screenshots, diagrams or metrics, and buttons for the next step, such as creating a pull request. Choosing a button sends its message to the agent. Agents can also test a web app in the Integrated Browser and show a recording with the result of each check."),
		default: false,
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
		agentHost: { key: AgentHostWorkPresentationConfigKey },
	},
} satisfies Record<string, IConfigurationPropertySchema>;
