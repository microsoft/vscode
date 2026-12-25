/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { env } from '../../../base/common/process.js';
import { IDefaultChatAgent, IProductConfiguration } from '../../../base/common/product.js';
import { ISandboxConfiguration } from '../../../base/parts/sandbox/common/sandboxTypes.js';

// Archived/empty defaultChatAgent so no default chat agent is active while keeping product.json intact.
const ARCHIVED_DEFAULT_CHAT_AGENT: IDefaultChatAgent = {
	extensionId: '',
	chatExtensionId: '',
	chatExtensionOutputId: '',
	chatExtensionOutputExtensionStateCommand: '',
	documentationUrl: '',
	termsStatementUrl: '',
	privacyStatementUrl: '',
	skusDocumentationUrl: '',
	optimizeUsageDocumentationUrl: '',
	publicCodeMatchesUrl: '',
	managePlanUrl: '',
	upgradePlanUrl: '',
	signUpUrl: '',
	provider: {
		default: { id: '', name: '' },
		enterprise: { id: '', name: '' },
		google: { id: '', name: '' },
		apple: { id: '', name: '' },
		microsoft: { id: '', name: '' }
	},
	providerExtensionId: '',
	providerUriSetting: '',
	providerScopes: [],
	entitlementUrl: '',
	entitlementSignupLimitedUrl: '',
	chatQuotaExceededContext: '',
	completionsQuotaExceededContext: '',
	walkthroughCommand: '',
	completionsMenuCommand: '',
	chatRefreshTokenCommand: '',
	generateCommitMessageCommand: '',
	resolveMergeConflictsCommand: '',
	completionsAdvancedSetting: '',
	completionsEnablementSetting: '',
	nextEditSuggestionsSetting: '',
	tokenEntitlementUrl: '',
	mcpRegistryDataUrl: '',
	mcpConnectorsUrl: '',
	managedSettingsUrl: ''
};

interface IPackageConfiguration {
	readonly version: string;
	readonly copilotRuntimeVersion?: string;
	readonly dependencies?: Readonly<Record<string, string>>;
}

function getDependencyVersion(packageConfiguration: IPackageConfiguration, packageName: string): string | undefined {
	return packageConfiguration.dependencies?.[packageName]?.replace(/^[~^]/, '');
}

/**
 * @deprecated It is preferred that you use `IProductService` if you can. This
 * allows web embedders to override our defaults. But for things like `product.quality`,
 * the use is fine because that property is not overridable.
 */
let product: IProductConfiguration;

// Native sandbox environment
const vscodeGlobal = (globalThis as { vscode?: { context?: { configuration(): ISandboxConfiguration | undefined } } }).vscode;
if (typeof vscodeGlobal !== 'undefined' && typeof vscodeGlobal.context !== 'undefined') {
	const configuration: ISandboxConfiguration | undefined = vscodeGlobal.context.configuration();
	if (configuration) {
		product = configuration.product;
		Object.assign(product, { defaultChatAgent: ARCHIVED_DEFAULT_CHAT_AGENT });
	} else {
		throw new Error('Sandbox: unable to resolve product configuration from preload script.');
	}
}
// _VSCODE environment
else if (globalThis._VSCODE_PRODUCT_JSON && globalThis._VSCODE_PACKAGE_JSON) {
	// Obtain values from product.json and package.json-data
	product = globalThis._VSCODE_PRODUCT_JSON as unknown as IProductConfiguration;
	Object.assign(product, { defaultChatAgent: ARCHIVED_DEFAULT_CHAT_AGENT });
	const packageConfiguration = globalThis._VSCODE_PACKAGE_JSON as unknown as IPackageConfiguration;

	// Running out of sources
	if (env['VSCODE_DEV']) {
		Object.assign(product, {
			nameShort: `${product.nameShort}`,
			nameLong: `${product.nameLong}`,
			dataFolderName: `${product.dataFolderName}-dev`,
			serverDataFolderName: product.serverDataFolderName ? `${product.serverDataFolderName}-dev` : undefined
		});
	}

	// Version is added during built time, but we still
	// want to have it running out of sources so we
	// read it from package.json only when we need it.
	if (!product.version) {
		Object.assign(product, {
			version: packageConfiguration.version
		});
	}

	if (!product.copilotVersions) {
		const sdk = getDependencyVersion(packageConfiguration, '@microsoft/copilot-sdk');
		if (packageConfiguration.copilotRuntimeVersion && sdk) {
			Object.assign(product, { copilotVersions: { runtime: packageConfiguration.copilotRuntimeVersion, sdk } });
		}
	}
}

// Web environment or unknown
else {

	// Built time configuration (do NOT modify)
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	product = { /*BUILD->INSERT_PRODUCT_CONFIGURATION*/ } as unknown as IProductConfiguration;

	// Running out of sources
	if (Object.keys(product).length === 0) {
		Object.assign(product, {
			version: '1.104.0-dev',
			nameShort: 'Velocity',
			nameLong: 'Javenly Velocity',
			applicationName: 'velocity',
			dataFolderName: '.velocity',
			urlProtocol: 'velocity',
			reportIssueUrl: 'https://github.com/javenly/velocity/issues/new',
			licenseName: 'MIT',
			licenseUrl: 'https://github.com/javenly/velocity/blob/main/LICENSE.txt',
			serverLicenseUrl: 'https://github.com/javenly/velocity/blob/main/LICENSE.txt',
			defaultChatAgent: ARCHIVED_DEFAULT_CHAT_AGENT
		});
	}
}

export default product;
