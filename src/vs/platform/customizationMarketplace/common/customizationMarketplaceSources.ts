/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../base/common/arrays.js';
import { raceCancellationError } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../configuration/common/configuration.js';
import { mcpGalleryServiceEnablementConfig, mcpGalleryServiceUrlConfig } from '../../mcp/common/mcpManagement.js';
import { CustomizationMarketplaceQueryProgressCallback, ICustomizationMarketplacePage, ICustomizationMarketplaceQuery, ICustomizationMarketplaceRequest, ICustomizationMarketplaceSourceInfo } from './customizationMarketplaceService.js';

export const enum CustomizationMarketplaceConfiguration {
	MarketplaceEnabled = 'chat.customizations.marketplace.enabled',
	AgentFinderPublicFeedEnabled = 'chat.customizations.marketplace.sources.publicFeed.enabled',
	CopilotConnectorsEnabled = 'chat.customizations.copilotConnectors.enabled',
	CopilotConnectorSuggestionsEnabled = 'chat.customizations.copilotConnectors.suggestions.enabled',
}

export const CustomizationMarketplaceSources = {
	PluginMarketplaces: {
		id: 'pluginMarketplaces',
		displayName: localize('customizationMarketplace.pluginMarketplaces', "Configured Plugin Marketplaces"),
		enablementSetting: CustomizationMarketplaceConfiguration.MarketplaceEnabled,
	},
	McpGallery: {
		id: 'mcpGallery',
		displayName: localize('customizationMarketplace.mcpGallery', "MCP Gallery"),
		enablementSetting: CustomizationMarketplaceConfiguration.MarketplaceEnabled,
		configurationDependencies: [mcpGalleryServiceUrlConfig, mcpGalleryServiceEnablementConfig],
	},
	AgentFinderPublicFeed: {
		id: 'agentFinder',
		displayName: localize('customizationMarketplace.githubFeed', "GitHub Feed"),
		enablementSetting: CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled,
		requiresMarketplaceVisibility: true,
	},
	CopilotConnectors: {
		id: 'copilotConnectors',
		displayName: localize('customizationMarketplace.copilotConnectors', "Copilot Connectors"),
		enablementSetting: CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled,
	},
} as const satisfies Record<string, ICustomizationMarketplaceSourceInfo>;

export function getEnabledCustomizationMarketplaceSources(configurationService: IConfigurationService, sources: readonly ICustomizationMarketplaceSourceInfo[]): readonly ICustomizationMarketplaceSourceInfo[] {
	return sources.filter(source => configurationService.getValue<boolean>(source.enablementSetting) === true &&
		(!source.requiresMarketplaceVisibility || configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.MarketplaceEnabled) === true));
}

export function getVisibleCustomizationMarketplaceSources(configurationService: IConfigurationService, sources: readonly ICustomizationMarketplaceSourceInfo[]): readonly ICustomizationMarketplaceSourceInfo[] {
	return configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.MarketplaceEnabled) === true
		? getEnabledCustomizationMarketplaceSources(configurationService, sources) : [];
}

export function affectsCustomizationMarketplaceSources(event: IConfigurationChangeEvent, sources: readonly ICustomizationMarketplaceSourceInfo[]): boolean {
	return event.affectsConfiguration(CustomizationMarketplaceConfiguration.MarketplaceEnabled)
		|| sources.some(source => event.affectsConfiguration(source.enablementSetting) ||
			source.configurationDependencies?.some(setting => event.affectsConfiguration(setting)));
}

export async function queryEnabledCustomizationMarketplaceSources(
	configurationService: IConfigurationService,
	sources: readonly ICustomizationMarketplaceSourceInfo[],
	options: ICustomizationMarketplaceQuery,
	token: CancellationToken,
	query: (request: ICustomizationMarketplaceRequest, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback) => Promise<ICustomizationMarketplacePage>,
	onProgress?: CustomizationMarketplaceQueryProgressCallback,
): Promise<ICustomizationMarketplacePage> {
	const getSourceIds = () => getEnabledCustomizationMarketplaceSources(configurationService, sources)
		.filter(source => !options.sourceIds || options.sourceIds.includes(source.id))
		.map(source => source.id);
	const sourceIds = getSourceIds();
	if (token.isCancellationRequested || sourceIds.length === 0) {
		throw new CancellationError();
	}
	const store = new DisposableStore();
	const cancellation = store.add(new CancellationTokenSource(token));
	const selectedSources = sources.filter(source => sourceIds.includes(source.id));
	store.add(configurationService.onDidChangeConfiguration(event => {
		const queryConfigurationChanged = selectedSources.some(source =>
			source.configurationDependencies?.some(setting => event.affectsConfiguration(setting)));
		if (queryConfigurationChanged ||
			(affectsCustomizationMarketplaceSources(event, sources) && !equals(sourceIds, getSourceIds()))) {
			cancellation.cancel();
		}
	}));
	try {
		return await raceCancellationError(query({ ...options, sourceIds }, cancellation.token, onProgress), cancellation.token);
	} finally {
		cancellation.cancel();
		store.dispose();
	}
}
