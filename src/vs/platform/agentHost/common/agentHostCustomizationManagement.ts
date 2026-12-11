/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vObj, vOptionalProp, vString, type IValidator, type ValidatorType } from '../../../base/common/validation.js';
import type { URI } from '../../../base/common/uri.js';
import type { AgentProvider, IAgentPluginInstallation, IAgentPluginInstallRequest, IAgentPluginMarketplace, IAgentPluginMarketplaceItem, IAgentPluginMarketplaceRefreshResult, IAgentPluginMarketplaceRemoveResult, IAgentPluginUninstallRequest } from './agent.js';

export interface IAgentHostCustomizationManagementService {
	installPlugin(provider: AgentProvider, request: IAgentPluginInstallRequest, session?: URI, chat?: URI): Promise<void>;
	listPluginInstallations(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]>;
	uninstallPlugin(provider: AgentProvider, request: IAgentPluginUninstallRequest, session?: URI, chat?: URI): Promise<void>;
	setPluginEnabled(provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void>;
	listPluginMarketplaces(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginMarketplace[]>;
	addPluginMarketplace(provider: AgentProvider, session: URI | undefined, source: string, chat?: URI): Promise<IAgentPluginMarketplace>;
	browsePluginMarketplace(provider: AgentProvider, session: URI | undefined, name: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceItem[]>;
	removePluginMarketplace(provider: AgentProvider, session: URI, name: string, force?: boolean, chat?: URI): Promise<IAgentPluginMarketplaceRemoveResult>;
	refreshPluginMarketplaces(provider: AgentProvider, session: URI, name?: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceRefreshResult[]>;
}

export const InstallPluginExtensionMethod = 'vscode/installPlugin';
export const ListPluginInstallationsExtensionMethod = 'vscode/listPluginInstallations';
export const UninstallPluginExtensionMethod = 'vscode/uninstallPlugin';
export const SetPluginEnabledExtensionMethod = 'vscode/setPluginEnabled';
export const SetSessionMcpServerEnabledMethod = 'vscode/setSessionMcpServerEnabled';
export const ListPluginMarketplacesExtensionMethod = 'vscode/listPluginMarketplaces';
export const AddPluginMarketplaceExtensionMethod = 'vscode/addPluginMarketplace';
export const BrowsePluginMarketplaceExtensionMethod = 'vscode/browsePluginMarketplace';
export const RemovePluginMarketplaceExtensionMethod = 'vscode/removePluginMarketplace';
export const RefreshPluginMarketplacesExtensionMethod = 'vscode/refreshPluginMarketplaces';

export function isPluginManagementMethod(method: string): method is keyof IAgentHostCustomizationManagementCommandMap {
	switch (method) {
		case InstallPluginExtensionMethod:
		case ListPluginInstallationsExtensionMethod:
		case UninstallPluginExtensionMethod:
		case SetPluginEnabledExtensionMethod:
		case ListPluginMarketplacesExtensionMethod:
		case AddPluginMarketplaceExtensionMethod:
		case BrowsePluginMarketplaceExtensionMethod:
		case RemovePluginMarketplaceExtensionMethod:
		case RefreshPluginMarketplacesExtensionMethod:
			return true;
		default:
			return false;
	}
}

const nonEmptyString: IValidator<string> = {
	validate: value => typeof value === 'string' && value.trim()
		? { content: value, error: undefined }
		: { content: undefined, error: { message: 'Expected a non-empty string' } },
	getJSONSchema: () => ({ type: 'string', minLength: 1 }),
};
const nullableBoolean: IValidator<boolean | null> = {
	validate: value => typeof value === 'boolean' || value === null
		? { content: value, error: undefined }
		: { content: undefined, error: { message: 'Expected a boolean or null' } },
	getJSONSchema: () => ({ type: ['boolean', 'null'] }),
};
const scope = {
	provider: nonEmptyString,
	session: vOptionalProp(nonEmptyString),
	chat: vOptionalProp(nonEmptyString),
};
export const pluginManagementScopeValidator = vObj(scope);
export const installPluginParamsValidator = vObj({ ...scope, source: nonEmptyString });
export const uninstallPluginParamsValidator = vObj({ ...scope, name: nonEmptyString, marketplace: vString(), directSourceId: vOptionalProp(nonEmptyString) });
export const setPluginEnabledParamsValidator = vObj({ ...scope, plugin: nonEmptyString, enabled: nullableBoolean, scope: vEnum('global', 'repository') });
export const setSessionMcpServerEnabledParamsValidator = vObj({ session: nonEmptyString, id: nonEmptyString, enabled: vBoolean() });
export const addPluginMarketplaceParamsValidator = vObj({ ...scope, source: nonEmptyString });
export const browsePluginMarketplaceParamsValidator = vObj({ ...scope, name: nonEmptyString });
export const removePluginMarketplaceParamsValidator = vObj({ ...scope, session: nonEmptyString, name: nonEmptyString, force: vOptionalProp(vBoolean()) });
export const refreshPluginMarketplacesParamsValidator = vObj({ ...scope, session: nonEmptyString, name: vOptionalProp(nonEmptyString) });

export const pluginInstallationsResultValidator = vArray(vObj({
	name: nonEmptyString,
	marketplace: vString(),
	directSourceId: vOptionalProp(vString()),
	enabled: vOptionalProp(vBoolean()),
	effectiveEnabled: vOptionalProp(vBoolean()),
	repositoryEnabled: vOptionalProp(nullableBoolean),
	managedDesiredEnabled: vOptionalProp(vBoolean()),
	team: vOptionalProp(vBoolean()),
	resource: vOptionalProp(nonEmptyString),
	contentRevision: vOptionalProp(vString()),
	version: vOptionalProp(vString()),
	description: vOptionalProp(vString()),
	verifiedSource: vOptionalProp(vObj({ repository: vString(), revision: vString() })),
	iconUrl: vOptionalProp(vString()),
}));
export const pluginMarketplaceResultValidator = vObj({
	name: nonEmptyString,
	source: nonEmptyString,
	isDefault: vBoolean(),
	managed: vBoolean(),
	available: vBoolean(),
	team: vOptionalProp(vBoolean()),
	autoUpdate: vOptionalProp(vBoolean()),
	autoUpdateManaged: vOptionalProp(vBoolean()),
});
export const pluginMarketplacesResultValidator = vArray(pluginMarketplaceResultValidator);
export const pluginMarketplaceItemsResultValidator = vArray(vObj({
	name: nonEmptyString,
	description: vOptionalProp(vString()),
	managedDesiredEnabled: vOptionalProp(vBoolean()),
	assignment: vOptionalProp(vObj({ state: nonEmptyString, reason: vOptionalProp(vString()) })),
}));
export const removePluginMarketplaceResultValidator = vObj({ removed: vBoolean(), dependentPlugins: vOptionalProp(vArray(vString())) });
export const refreshPluginMarketplacesResultValidator = vArray(vObj({ name: nonEmptyString, success: vBoolean(), error: vOptionalProp(vString()) }));

export interface IAgentHostCustomizationManagementCommandMap {
	[InstallPluginExtensionMethod]: { params: ValidatorType<typeof installPluginParamsValidator>; result: void };
	[ListPluginInstallationsExtensionMethod]: { params: ValidatorType<typeof pluginManagementScopeValidator>; result: ValidatorType<typeof pluginInstallationsResultValidator> };
	[UninstallPluginExtensionMethod]: { params: ValidatorType<typeof uninstallPluginParamsValidator>; result: void };
	[SetPluginEnabledExtensionMethod]: { params: ValidatorType<typeof setPluginEnabledParamsValidator>; result: void };
	[ListPluginMarketplacesExtensionMethod]: { params: ValidatorType<typeof pluginManagementScopeValidator>; result: ValidatorType<typeof pluginMarketplacesResultValidator> };
	[AddPluginMarketplaceExtensionMethod]: { params: ValidatorType<typeof addPluginMarketplaceParamsValidator>; result: ValidatorType<typeof pluginMarketplaceResultValidator> };
	[BrowsePluginMarketplaceExtensionMethod]: { params: ValidatorType<typeof browsePluginMarketplaceParamsValidator>; result: ValidatorType<typeof pluginMarketplaceItemsResultValidator> };
	[RemovePluginMarketplaceExtensionMethod]: { params: ValidatorType<typeof removePluginMarketplaceParamsValidator>; result: ValidatorType<typeof removePluginMarketplaceResultValidator> };
	[RefreshPluginMarketplacesExtensionMethod]: { params: ValidatorType<typeof refreshPluginMarketplacesParamsValidator>; result: ValidatorType<typeof refreshPluginMarketplacesResultValidator> };
}
