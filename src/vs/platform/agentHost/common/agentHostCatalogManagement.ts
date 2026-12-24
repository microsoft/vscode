/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { URI } from '../../../base/common/uri.js';
import { vArray, vBoolean, vEnum, vLiteral, vNumber, vObj, vOptionalProp, vString, vUndefined, vUnion, type IValidator, type ValidatorType } from '../../../base/common/validation.js';
import type { IAgentCustomizationInstallation, IAgentCustomizationInstallationApplyRequest, IAgentCustomizationInstallationApplyResult, IAgentCustomizationInstallationPreparation, IAgentCustomizationInstallationRequest, IAgentCustomizationMarketplaceSearchRequest, IAgentCustomizationMarketplaceSearchResult } from './agent.js';
import { McpServerType, type IMcpServerConfiguration } from '../../mcp/common/mcpPlatformTypes.js';

export interface IAgentHostCatalogManagementService {
	searchCustomizationMarketplace(provider: string, session: URI, request: IAgentCustomizationMarketplaceSearchRequest): Promise<IAgentCustomizationMarketplaceSearchResult>;
	listCustomizationInstallations(provider: string, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	prepareCustomizationInstallation(provider: string, session: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }): Promise<IAgentCustomizationInstallationPreparation>;
	applyCustomizationInstallation(provider: string, request: IAgentCustomizationInstallationApplyRequest): Promise<IAgentCustomizationInstallationApplyResult | undefined>;
	recoverCustomizationInstallations(provider: string, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	addMcpServerConfiguration(provider: string, name: string, config: IMcpServerConfiguration): Promise<void>;
}

export const SearchCustomizationMarketplaceMethod = 'vscode/searchCustomizationMarketplace';
export const ListCustomizationInstallationsMethod = 'vscode/listCustomizationInstallations';
export const PrepareCustomizationInstallationMethod = 'vscode/prepareCustomizationInstallation';
export const ApplyCustomizationInstallationMethod = 'vscode/applyCustomizationInstallation';
export const RecoverCustomizationInstallationsMethod = 'vscode/recoverCustomizationInstallations';
export const AddMcpServerConfigurationMethod = 'vscode/addMcpServerConfiguration';

export function isCatalogManagementMethod(method: string): method is keyof IAgentHostCatalogManagementCommandMap {
	return method === SearchCustomizationMarketplaceMethod || method === ListCustomizationInstallationsMethod
		|| method === PrepareCustomizationInstallationMethod || method === ApplyCustomizationInstallationMethod
		|| method === RecoverCustomizationInstallationsMethod || method === AddMcpServerConfigurationMethod;
}

const nonEmptyString: IValidator<string> = {
	validate: value => typeof value === 'string' && value.trim()
		? { content: value, error: undefined }
		: { content: undefined, error: { message: 'Expected a non-empty string' } },
	getJSONSchema: () => ({ type: 'string', minLength: 1 }),
};

function dictionary<T>(validator: IValidator<T>): IValidator<Record<string, T>> {
	return {
		validate: value => {
			if (!value || typeof value !== 'object' || Array.isArray(value)) {
				return { content: undefined, error: { message: 'Expected a dictionary' } };
			}
			const entries: [string, T][] = [];
			for (const [key, entry] of Object.entries(value)) {
				const validated = validator.validate(entry);
				if (validated.error) {
					return { content: undefined, error: validated.error };
				}
				entries.push([key, validated.content]);
			}
			return { content: Object.fromEntries(entries), error: undefined };
		},
		getJSONSchema: () => ({ type: 'object', additionalProperties: validator.getJSONSchema() }),
	};
}

const strings = vArray(vString());
const stringDictionary = dictionary(vString());
const scope = { provider: nonEmptyString, session: nonEmptyString };
export const catalogScopeValidator = vObj(scope);
export const searchCatalogParamsValidator = vObj({
	...scope,
	request: vObj({ query: vString(), feedId: vOptionalProp(nonEmptyString), mediaType: vOptionalProp(vString()), limit: vNumber(), cursor: vOptionalProp(vString()) }),
});
const installationRequest = vObj({
	mediaType: nonEmptyString, identifier: nonEmptyString, displayName: vString(), description: vString(),
	version: vOptionalProp(vString()), itemUrl: vOptionalProp(vString()), selectionId: vOptionalProp(vString()), catalogIdentity: vOptionalProp(vString()),
	installation: vUnion(
		vObj({ kind: vLiteral('skill') }),
		vObj({ kind: vLiteral('mcp'), source: vOptionalProp(vObj({ kind: vLiteral('url'), mediaType: vLiteral('application/mcp-server+json'), url: nonEmptyString })) }),
		vObj({ kind: vLiteral('plugin') }),
		vObj({ kind: vLiteral('configuredPlugin'), name: nonEmptyString, marketplace: nonEmptyString }),
	),
});
export const prepareCatalogParamsValidator = vObj({ ...scope, request: vUnion(vObj({ installationId: nonEmptyString }), installationRequest) });
const valueCategory = vEnum('header', 'url-variable', 'environment-variable', 'runtime-argument', 'package-argument');
const handle = { hostGeneration: nonEmptyString, ownershipToken: nonEmptyString };
export const applyCatalogParamsValidator = vObj({
	provider: nonEmptyString,
	request: vObj({
		...handle, operationId: nonEmptyString,
		answers: vOptionalProp(vObj({
			choiceId: nonEmptyString,
			inputs: vArray(vObj({ key: nonEmptyString, category: valueCategory, value: vString() })),
			secrets: vArray(vObj({ placeholder: nonEmptyString, value: vString() })),
		})),
	}),
});
const nullableValue: IValidator<string | number | null> = {
	validate: value => value === null || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)
		? { content: value, error: undefined }
		: { content: undefined, error: { message: 'Expected string, finite number or null' } },
	getJSONSchema: () => ({ type: ['string', 'number', 'null'] }),
};
const commonMcp = { version: vOptionalProp(vString()), gallery: vOptionalProp(vUnion(vBoolean(), vString())) };
export const addMcpConfigurationParamsValidator = vObj({
	provider: nonEmptyString, name: nonEmptyString,
	config: vUnion(
		vObj({
			...commonMcp, type: vEnum(McpServerType.LOCAL), command: nonEmptyString, args: vOptionalProp(strings),
			env: vOptionalProp(dictionary(nullableValue)), envFile: vOptionalProp(vString()), cwd: vOptionalProp(vString()), sandboxEnabled: vOptionalProp(vBoolean()),
			sandbox: vOptionalProp(vObj({
				network: vOptionalProp(vObj({ allowedDomains: vOptionalProp(strings), deniedDomains: vOptionalProp(strings) })),
				filesystem: vOptionalProp(vObj({ denyRead: vOptionalProp(strings), allowWrite: vOptionalProp(strings), denyWrite: vOptionalProp(strings) })),
			})),
			dev: vOptionalProp(vObj({ watch: vOptionalProp(vUnion(vString(), strings)), debug: vOptionalProp(vObj({ type: vEnum('node', 'debugpy'), debugpyPath: vOptionalProp(vString()) })) })),
		}),
		vObj({
			...commonMcp, type: vEnum(McpServerType.REMOTE), transport: vOptionalProp(vEnum('http', 'sse')), url: nonEmptyString,
			headers: vOptionalProp(stringDictionary), oauth: vOptionalProp(vObj({ clientId: vOptionalProp(vString()) })),
			dev: vOptionalProp(vObj({ watch: vOptionalProp(vUnion(vString(), strings)), debug: vOptionalProp(vObj({ type: vEnum('node', 'debugpy'), debugpyPath: vOptionalProp(vString()) })) })),
		}),
	),
});
export const searchCatalogResultValidator = vUnion(
	vObj({ kind: vLiteral('unavailable'), reason: vEnum('session', 'unsupported', 'authentication') }),
	vObj({
		kind: vLiteral('page'), nextCursor: vOptionalProp(vString()),
		items: vArray(vObj({
			selectionId: nonEmptyString, identifier: vOptionalProp(vString()), catalogIdentity: vOptionalProp(vString()), iconUrl: vOptionalProp(vString()),
			categories: vOptionalProp(strings), compatibilityTags: vOptionalProp(strings), kind: vEnum('skill', 'mcp', 'plugin'),
			displayName: vString(), description: vOptionalProp(vString()), publisher: vOptionalProp(vString()), pluginName: vOptionalProp(vString()),
			marketplace: vOptionalProp(vString()), marketplaceSource: vOptionalProp(vString()), itemUrl: vOptionalProp(vString()), version: vOptionalProp(vString()),
			repository: vOptionalProp(vString()), path: vOptionalProp(vString()), connectorIds: vOptionalProp(strings), installCount: vOptionalProp(vNumber()),
			installable: vBoolean(), unavailableMessage: vOptionalProp(vString()),
		})),
	}),
);
const receipt = {
	installationId: nonEmptyString, mediaType: nonEmptyString, state: vEnum('installed', 'missing', 'error'), errorMessage: vOptionalProp(vString()),
	catalogue: vOptionalProp(vObj({
		resourceId: vOptionalProp(vString()), itemUrl: vOptionalProp(vString()), displayName: vString(), description: vOptionalProp(vString()),
		publisher: vOptionalProp(vString()), version: vOptionalProp(vString()), source: vString(),
	})),
};
export const catalogInstallationsResultValidator = vArray(vUnion(
	vObj({ ...receipt, kind: vLiteral('skill'), name: vString(), targetUri: vOptionalProp(nonEmptyString) }),
	vObj({ ...receipt, kind: vLiteral('mcp'), serverName: vString() }),
));
const review = { operationId: nonEmptyString, action: vEnum('install', 'uninstall'), displayName: vString(), target: vString() };
const files = { source: vString(), fileCount: vNumber(), totalBytes: vNumber(), description: vOptionalProp(vString()) };
export const prepareCatalogResultValidator = vUnion(
	vObj({
		...handle, kind: vLiteral('review'),
		review: vUnion(
			vObj({ ...review, ...files, kind: vLiteral('skill'), filesModified: vOptionalProp(vBoolean()) }),
			vObj({ ...review, kind: vLiteral('mcp'), serverName: vString(), endpoint: vOptionalProp(vString()), command: vOptionalProp(vString()), args: vOptionalProp(strings), env: vOptionalProp(stringDictionary), configurationFields: strings, restoresPreviousConfiguration: vOptionalProp(vBoolean()), preservesSharedAuthentication: vOptionalProp(vBoolean()) }),
			vObj({ ...review, ...files, action: vLiteral('install'), kind: vLiteral('plugin'), version: vOptionalProp(vString()), installsDisabled: vBoolean(), mcpServerCount: vNumber() }),
		),
	}),
	vObj({
		...handle, kind: vLiteral('configuration'), operationId: nonEmptyString, displayName: vString(), serverName: vString(), target: vString(), recommendedChoiceId: vOptionalProp(vString()),
		choices: vArray(vObj({
			choiceId: nonEmptyString, transport: vString(), endpointSummary: vOptionalProp(vString()), command: vOptionalProp(vString()), env: vOptionalProp(stringDictionary), configurationFields: strings,
			values: vArray(vObj({ key: nonEmptyString, category: valueCategory, valueType: vEnum('string', 'number', 'boolean', 'path', 'enum'), required: vBoolean(), isRepeated: vBoolean(), defaultValue: vOptionalProp(vString()), title: vOptionalProp(vString()), description: vOptionalProp(vString()), enumValues: vOptionalProp(strings) })),
			secrets: vArray(vObj({ key: nonEmptyString, placeholder: nonEmptyString, title: vOptionalProp(vString()) })),
		})),
	}),
);
export const applyCatalogResultValidator = vUnion(
	vUndefined(),
	vObj({ kind: vLiteral('receipt'), installationId: nonEmptyString }),
	vObj({ kind: vLiteral('plugin'), name: nonEmptyString, repository: nonEmptyString, ref: nonEmptyString, path: vString() }),
);

export interface IAgentHostCatalogManagementCommandMap {
	[SearchCustomizationMarketplaceMethod]: { params: ValidatorType<typeof searchCatalogParamsValidator>; result: ValidatorType<typeof searchCatalogResultValidator> };
	[ListCustomizationInstallationsMethod]: { params: ValidatorType<typeof catalogScopeValidator>; result: ValidatorType<typeof catalogInstallationsResultValidator> };
	[PrepareCustomizationInstallationMethod]: { params: ValidatorType<typeof prepareCatalogParamsValidator>; result: ValidatorType<typeof prepareCatalogResultValidator> };
	[ApplyCustomizationInstallationMethod]: { params: { provider: string; request: IAgentCustomizationInstallationApplyRequest }; result: ValidatorType<typeof applyCatalogResultValidator> };
	[RecoverCustomizationInstallationsMethod]: { params: ValidatorType<typeof catalogScopeValidator>; result: ValidatorType<typeof catalogInstallationsResultValidator> };
	[AddMcpServerConfigurationMethod]: { params: { provider: string; name: string; config: IMcpServerConfiguration }; result: void };
}
