/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../nls.js';
import { ArtifactIntegrationsSettingId } from '../../artifactIntegrations/common/artifactIntegration.js';
import { ConfigurationScope, IConfigurationPropertySchema } from '../../configuration/common/configurationRegistry.js';
import product from '../../product/common/product.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostArtifactToolsConfigKey, AgentHostGitHubArtifactIgnoredChecksConfigKey } from './agentHostSchema.js';
import { ArtifactToolsSettingId } from './agentService.js';
import { gitHubPullRequestMarkReadyIgnoredChecksSetting } from './githubPullRequestArtifact.js';

export const artifactToolsConfigurationProperties = {
	[ArtifactIntegrationsSettingId]: {
		type: 'boolean',
		markdownDescription: nls.localize('chat.artifactIntegrations.enabled', "Enables live state, actions, and opt-in Autopilot for recorded artifacts, including extension integrations. While enabled, Agent Merge is unavailable regardless of `#chat.agentMerge.enabled#`. Switching stops the previous system's automation without clearing saved choices or history. Previously enabled rules can resume when switching back. This does not enable new Autopilot rules or change ordinary artifact recording (`#chat.artifactTools.enabled#`)."),
		default: product.quality === 'insider',
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
		experiment: { mode: 'startup' },
		agentHost: { key: AgentHostArtifactIntegrationsConfigKey },
	},
	[ArtifactToolsSettingId]: {
		type: 'boolean',
		description: nls.localize('chat.artifactTools.enabled', "When enabled, agents can record artifacts — pull requests, issues, commits, websites, files and other resources — which are surfaced above the chat input."),
		default: true,
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental', 'advanced'],
		experiment: { mode: 'auto' },
		agentHost: { key: AgentHostArtifactToolsConfigKey },
	},
	[gitHubPullRequestMarkReadyIgnoredChecksSetting]: {
		type: 'array',
		items: { type: 'string' },
		default: [],
		scope: ConfigurationScope.RESOURCE,
		tags: ['experimental', 'advanced'],
		markdownDescription: nls.localize('prArtifact.ignoredChecks.setting', "Check names that do not need to pass before a draft pull request counts as ready for review: before **Automatically Mark Ready** runs for a pull request artifact, and before Agent Merge offers **Mark Ready**. Matching is case-sensitive; `*` matches any text, and other characters are literal. These checks remain visible, are still repaired when required, and must still pass for automatic merging. This setting does not enable automation."),
		agentHost: { key: AgentHostGitHubArtifactIgnoredChecksConfigKey },
	},
} satisfies Record<string, IConfigurationPropertySchema>;
