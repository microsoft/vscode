/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../base/common/arrays.js';
import { Barrier, RunOnceScheduler, ThrottledDelayer, timeout } from '../../../../base/common/async.js';
import { CancellationToken, cancelOnDispose } from '../../../../base/common/cancellation.js';
import { CopilotServiceKind, ICopilotTokenInfo, IDefaultAccount, IDefaultAccountAuthenticationProvider, IEntitlementsData, IPolicyData, MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID, asGitHubAccount, parseCopilotTokenFields } from '../../../../base/common/defaultAccount.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { derived, IObservable, runOnChange } from '../../../../base/common/observable.js';
import { isWeb } from '../../../../base/common/platform.js';
import { IDefaultChatAgent } from '../../../../base/common/product.js';
import { extUri } from '../../../../base/common/resources.js';
import { isObject, isUndefined, Mutable } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { AgentHostCopilotM365EnabledSettingId, ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountProvider, IDefaultAccountRefreshOptions, IDefaultAccountService, IManagedSettingsCompatibilityError, MANAGED_SETTINGS_UPDATE_REQUIRED_ERROR_CODE, ManagedSettingsFetchStatus } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { copilotConnectorsScope, copilotCredentialBaselineScopes } from '../../../../platform/github/common/connectors/connectors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IFileManagedSettingsService, INativeManagedSettingsService, ManagedSettingsChannel, ManagedSettingsData, resolveForceRemoteSettingsRefresh } from '../../../../platform/policy/common/copilotManagedSettings.js';
import { IManagedSettingsFreshness, IManagedSettingsFreshnessScope, isManagedSettingsFreshnessBlocking, isManagedSettingsFreshnessSatisfiedFor, MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED, ManagedSettingsFreshnessFailure, ManagedSettingsFreshnessState } from '../../../../platform/policy/common/managedSettingsFreshness.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { asJson, asText, IRequestService, isSuccess, readHeader, retryAfterFromHeaders } from '../../../../platform/request/common/request.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAuthenticationAccessService } from '../../authentication/browser/authenticationAccessService.js';
import { IAuthenticationUsageService } from '../../authentication/browser/authenticationUsageService.js';
import { AuthenticationSession, AuthenticationSessionAccount, AuthenticationSessionsChangeEvent, IAuthenticationExtensionsService, IAuthenticationService } from '../../authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { IHostService } from '../../host/browser/host.js';
import { getGitHubEnterpriseUri } from '../common/githubEnterprise.js';
import { adaptManagedSettings, appendManagedSettingsClientIdentity, IManagedSettingsResponse, parseManagedSettingsCompatibilityError } from './managedSettings.js';

interface IDefaultAccountConfig {
	readonly preferredExtensions: string[];
	readonly authenticationProvider: {
		readonly default: {
			readonly id: string;
			readonly name: string;
		};
		readonly enterprise: {
			readonly id: string;
			readonly name: string;
		};
		readonly enterpriseProviderConfig: string;
		readonly scopes: string[][];
	};
	readonly tokenEntitlementUrl: string;
	readonly entitlementUrl: string;
	readonly mcpRegistryDataUrl: string;
	readonly managedSettingsUrl: string;
}

export const DEFAULT_ACCOUNT_SIGN_IN_COMMAND = 'workbench.actions.accounts.signIn';

export const enum DefaultAccountStatus {
	Uninitialized = 'uninitialized',
	Unavailable = 'unavailable',
	Available = 'available',
}

export const CONTEXT_DEFAULT_ACCOUNT_STATE = new RawContextKey<string>('defaultAccountStatus', DefaultAccountStatus.Uninitialized);
const CACHED_POLICY_DATA_KEY = 'defaultAccount.cachedPolicyData';
/** Holds the label of the remembered Microsoft account. Kept apart from the account preferences of the authentication service for now. */
const MICROSOFT_ACCOUNT_KEY = 'defaultAccount.microsoftAccount';
const ACCOUNT_DATA_POLL_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const MANAGED_SETTINGS_REQUEST_TIMEOUT_MS = 5000;

interface ITokenEntitlementsResponse {
	token: string;
}

interface IMcpRegistryProvider {
	readonly url: string;
	readonly registry_access: 'allow_all' | 'registry_only';
	readonly owner?: {
		readonly login: string;
		readonly id: number;
		readonly type: string;
		readonly parent_login: string | null;
		readonly priority: number;
	};
}

interface IMcpRegistryResponse {
	readonly mcp_registries: ReadonlyArray<IMcpRegistryProvider>;
}

function toDefaultAccountConfig(defaultChatAgent: IDefaultChatAgent): IDefaultAccountConfig {
	return {
		preferredExtensions: [
			defaultChatAgent.chatExtensionId,
			defaultChatAgent.extensionId,
		],
		authenticationProvider: {
			default: {
				id: defaultChatAgent.provider.default.id,
				name: defaultChatAgent.provider.default.name,
			},
			enterprise: {
				id: defaultChatAgent.provider.enterprise.id,
				name: defaultChatAgent.provider.enterprise.name,
			},
			enterpriseProviderConfig: `${defaultChatAgent.completionsAdvancedSetting}.authProvider`,
			scopes: defaultChatAgent.providerScopes,
		},
		entitlementUrl: defaultChatAgent.entitlementUrl,
		tokenEntitlementUrl: defaultChatAgent.tokenEntitlementUrl,
		mcpRegistryDataUrl: defaultChatAgent.mcpRegistryDataUrl,
		managedSettingsUrl: defaultChatAgent.managedSettingsUrl,
	};
}

export class DefaultAccountService extends Disposable implements IDefaultAccountService {
	declare _serviceBrand: undefined;

	private defaultAccount: IDefaultAccount | null = null;
	get currentDefaultAccount(): IDefaultAccount | null { return this.defaultAccount; }
	get policyData(): IPolicyData | null { return this.defaultAccountProvider?.policyData ?? null; }
	get copilotTokenInfo(): ICopilotTokenInfo | null { return this.defaultAccountProvider?.copilotTokenInfo ?? null; }

	get managedSettingsFetchStatus(): ManagedSettingsFetchStatus { return this.defaultAccountProvider?.managedSettingsFetchStatus ?? null; }
	get managedSettingsFetchedAt(): number | null { return this.defaultAccountProvider?.managedSettingsFetchedAt ?? null; }
	get managedSettingsRawResponse(): unknown { return this.defaultAccountProvider?.managedSettingsRawResponse ?? null; }
	get managedSettingsCompatibilityError(): IManagedSettingsCompatibilityError | null { return this.defaultAccountProvider?.managedSettingsCompatibilityError ?? null; }
	get managedSettingsFreshness(): IManagedSettingsFreshness { return this.defaultAccountProvider?.managedSettingsFreshness ?? MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED; }

	private readonly initBarrier = new Barrier();

	private readonly _onDidChangeDefaultAccount = this._register(new Emitter<IDefaultAccount | null>());
	readonly onDidChangeDefaultAccount = this._onDidChangeDefaultAccount.event;

	private readonly _onDidChangePolicyData = this._register(new Emitter<IPolicyData | null>());
	readonly onDidChangePolicyData = this._onDidChangePolicyData.event;

	private readonly _onDidChangeCopilotTokenInfo = this._register(new Emitter<ICopilotTokenInfo | null>());
	readonly onDidChangeCopilotTokenInfo = this._onDidChangeCopilotTokenInfo.event;

	private readonly _onDidChangeManagedSettingsCompatibilityError = this._register(new Emitter<IManagedSettingsCompatibilityError | null>());
	readonly onDidChangeManagedSettingsCompatibilityError = this._onDidChangeManagedSettingsCompatibilityError.event;

	private readonly _onDidChangeManagedSettingsFreshness = this._register(new Emitter<IManagedSettingsFreshness>());
	readonly onDidChangeManagedSettingsFreshness = this._onDidChangeManagedSettingsFreshness.event;

	private readonly defaultAccountConfig: IDefaultAccountConfig;
	private defaultAccountProvider: IDefaultAccountProvider | null = null;

	constructor(
		@IProductService productService: IProductService,
	) {
		super();
		this.defaultAccountConfig = toDefaultAccountConfig(productService.defaultChatAgent);
	}

	async getDefaultAccount(): Promise<IDefaultAccount | null> {
		await this.initBarrier.wait();
		return this.defaultAccount;
	}

	getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider {
		if (this.defaultAccountProvider) {
			return this.defaultAccountProvider.getDefaultAccountAuthenticationProvider();
		}
		return {
			...this.defaultAccountConfig.authenticationProvider.default,
			enterprise: false
		};
	}

	setDefaultAccountProvider(provider: IDefaultAccountProvider): void {
		if (this.defaultAccountProvider) {
			throw new Error('Default account provider is already set');
		}

		this.defaultAccountProvider = provider;
		this._register(provider.onDidChangeManagedSettingsCompatibilityError(error => this._onDidChangeManagedSettingsCompatibilityError.fire(error)));
		this._register(provider.onDidChangeManagedSettingsFreshness(freshness => this._onDidChangeManagedSettingsFreshness.fire(freshness)));
		if (this.defaultAccountProvider.policyData) {
			this._onDidChangePolicyData.fire(this.defaultAccountProvider.policyData);
		}
		if (this.defaultAccountProvider.managedSettingsCompatibilityError) {
			this._onDidChangeManagedSettingsCompatibilityError.fire(this.defaultAccountProvider.managedSettingsCompatibilityError);
		}
		if (this.defaultAccountProvider.managedSettingsFreshness.state !== ManagedSettingsFreshnessState.NotRequired) {
			this._onDidChangeManagedSettingsFreshness.fire(this.defaultAccountProvider.managedSettingsFreshness);
		}
		provider.refresh().then(account => {
			this.defaultAccount = account;
		}).finally(() => {
			this.initBarrier.open();
			this._register(provider.onDidChangeDefaultAccount(account => this.setDefaultAccount(account)));
			this._register(provider.onDidChangePolicyData(policyData => this._onDidChangePolicyData.fire(policyData)));
			this._register(provider.onDidChangeCopilotTokenInfo(tokenInfo => this._onDidChangeCopilotTokenInfo.fire(tokenInfo)));
		});
	}

	async refresh(options?: IDefaultAccountRefreshOptions): Promise<IDefaultAccount | null> {
		await this.initBarrier.wait();

		const account = await this.defaultAccountProvider?.refresh(options);
		this.setDefaultAccount(account ?? null);
		return this.defaultAccount;
	}

	async signIn(options?: { additionalScopes?: readonly string[]; keepMinimalSignIn?: boolean;[key: string]: unknown }): Promise<IDefaultAccount | null> {
		await this.initBarrier.wait();
		return this.defaultAccountProvider?.signIn(options) ?? null;
	}

	async signOut(): Promise<void> {
		await this.initBarrier.wait();
		await this.defaultAccountProvider?.signOut();
	}

	async rememberMicrosoftAccount(account: { readonly id: string; readonly label: string }, service: CopilotServiceKind): Promise<void> {
		await this.initBarrier.wait();
		await this.defaultAccountProvider?.rememberMicrosoftAccount(account, service);
	}

	async forgetMicrosoftAccount(): Promise<void> {
		await this.initBarrier.wait();
		await this.defaultAccountProvider?.forgetMicrosoftAccount();
	}

	resolveGitHubUrl(path: string): string | undefined {
		if (this.defaultAccountProvider) {
			return this.defaultAccountProvider.resolveGitHubUrl(path);
		}

		return `https://github.com/${path}`;
	}

	private setDefaultAccount(account: IDefaultAccount | null): void {
		if (equals(this.defaultAccount, account)) {
			return;
		}
		this.defaultAccount = account;
		this._onDidChangeDefaultAccount.fire(this.defaultAccount);
	}
}

interface IAccountPolicyData {
	readonly accountId: string;
	readonly enterpriseUri?: string;
	readonly policyData: IPolicyData;
	readonly entitlementsFetchedAt?: number;
	readonly tokenEntitlementsFetchedAt?: number;
	readonly mcpRegistryDataFetchedAt?: number;
	readonly managedSettingsFetchedAt?: number;
	readonly managedSettingsScope?: IManagedSettingsFreshnessScope;
	readonly managedSettingsCompatibilityError?: IManagedSettingsCompatibilityError;
}

interface ICachedAccountData {
	readonly accountPolicyData: IAccountPolicyData;
	readonly copilotTokenInfo?: ICopilotTokenInfo;
}

interface IDefaultAccountData {
	accountId: string;
	defaultAccount: IDefaultAccount;
	enterpriseUri?: URI;
	policyData: IAccountPolicyData | null;
	copilotTokenInfo: ICopilotTokenInfo | null;
}

interface IAccountSessionContext {
	readonly authenticationProvider: IDefaultAccountAuthenticationProvider;
	readonly enterpriseUri: URI | undefined;
}

type ManagedSettingsRequestResult =
	| { readonly kind: 'success'; readonly data: Partial<IPolicyData> }
	| { readonly kind: 'noSettings' }
	| { readonly kind: 'updateRequired'; readonly error: IManagedSettingsCompatibilityError }
	| { readonly kind: 'network' }
	| { readonly kind: 'rateLimited' }
	| { readonly kind: 'httpError'; readonly status: number }
	| { readonly kind: 'malformed' };

type ManagedSettingsBlockedFreshness = Extract<IManagedSettingsFreshness, { state: ManagedSettingsFreshnessState.Blocked }>;

interface IManagedSettingsSources {
	readonly nativeMdm: ManagedSettingsData;
	readonly file: ManagedSettingsData;
}

interface IAuthenticatedRequestOptions {
	readonly requestTimeoutMs?: number;
	readonly retryNotFound?: boolean;
	readonly sessionContext?: IAccountSessionContext;
}

type DefaultAccountStatusTelemetry = {
	status: string;
	initial: boolean;
};

type DefaultAccountStatusTelemetryClassification = {
	owner: 'sandy081';
	comment: 'Log default account availability status';
	status: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Indicates whether default account is available or not.' };
	initial: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Indicates whether this is the initial status report.' };
};

type ManagedSettingsFetchTelemetry = {
	outcome: string;
	rateLimitBackoffActive: boolean;
};

type ManagedSettingsFetchTelemetryClassification = {
	owner: 'joshspicer';
	comment: 'Outcome of a fetch against the enterprise managed_settings endpoint. Used to detect endpoint regressions and abnormal failure rates in the wild.';
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'High-level outcome: a numeric HTTP status (`status:NNN`), or one of `ok` / `no-response` / `parse-error`.' };
	rateLimitBackoffActive: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'True when the request was short-circuited because a prior rate-limit Retry-After window was still active.' };
};

export class DefaultAccountProvider extends Disposable implements IDefaultAccountProvider {

	private _defaultAccount: IDefaultAccountData | null = null;
	get defaultAccount(): IDefaultAccount | null { return this._defaultAccount?.defaultAccount ?? null; }

	private _policyData: IAccountPolicyData | null = null;
	get policyData(): IPolicyData | null { return this._policyData?.policyData ?? null; }

	private _copilotTokenInfo: ICopilotTokenInfo | null = null;
	get copilotTokenInfo(): ICopilotTokenInfo | null { return this._copilotTokenInfo; }

	private _managedSettingsFetchStatus: ManagedSettingsFetchStatus = null;
	get managedSettingsFetchStatus(): ManagedSettingsFetchStatus { return this._managedSettingsFetchStatus; }
	get managedSettingsFetchedAt(): number | null { return this._policyData?.managedSettingsFetchedAt ?? null; }

	private _managedSettingsRawResponse: unknown = null;
	get managedSettingsRawResponse(): unknown { return this._managedSettingsRawResponse; }

	private _managedSettingsCompatibilityError: IManagedSettingsCompatibilityError | null = null;
	get managedSettingsCompatibilityError(): IManagedSettingsCompatibilityError | null { return this._managedSettingsCompatibilityError; }

	private _managedSettingsFreshness: IManagedSettingsFreshness = MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED;
	get managedSettingsFreshness(): IManagedSettingsFreshness { return this._managedSettingsFreshness; }

	private readonly _onDidChangeDefaultAccount = this._register(new Emitter<IDefaultAccount | null>());
	readonly onDidChangeDefaultAccount = this._onDidChangeDefaultAccount.event;

	private readonly _onDidChangePolicyData = this._register(new Emitter<IPolicyData | null>());
	readonly onDidChangePolicyData = this._onDidChangePolicyData.event;

	private readonly _onDidChangeCopilotTokenInfo = this._register(new Emitter<ICopilotTokenInfo | null>());
	readonly onDidChangeCopilotTokenInfo = this._onDidChangeCopilotTokenInfo.event;

	private readonly _onDidChangeManagedSettingsCompatibilityError = this._register(new Emitter<IManagedSettingsCompatibilityError | null>());
	readonly onDidChangeManagedSettingsCompatibilityError = this._onDidChangeManagedSettingsCompatibilityError.event;

	private readonly _onDidChangeManagedSettingsFreshness = this._register(new Emitter<IManagedSettingsFreshness>());
	readonly onDidChangeManagedSettingsFreshness = this._onDidChangeManagedSettingsFreshness.event;

	private readonly accountStatusContext: IContextKey<string>;
	private initialized = false;
	private readonly initPromise: Promise<void>;
	private readonly updateThrottler = this._register(new ThrottledDelayer(100));
	private pendingAccountUpdate: (() => Promise<void>) | undefined;
	private readonly accountDataPollScheduler = this._register(new RunOnceScheduler(() => this.refetchDefaultAccount(), ACCOUNT_DATA_POLL_INTERVAL_MS));
	private readonly mcpRegistryToken: IObservable<CancellationToken>;
	private readonly failedManagedSettingsFreshness = new Map<string, ManagedSettingsBlockedFreshness>();

	constructor(
		private readonly defaultAccountConfig: IDefaultAccountConfig,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IAuthenticationExtensionsService private readonly authenticationExtensionsService: IAuthenticationExtensionsService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IRequestService private readonly requestService: IRequestService,
		@ILogService private readonly logService: ILogService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IProductService private readonly productService: IProductService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@IHostService private readonly hostService: IHostService,
		@IAuthenticationUsageService private readonly authenticationUsageService: IAuthenticationUsageService,
		@IAuthenticationAccessService private readonly authenticationAccessService: IAuthenticationAccessService,
		@INativeManagedSettingsService private readonly nativeManagedSettingsService: INativeManagedSettingsService,
		@IFileManagedSettingsService private readonly fileManagedSettingsService: IFileManagedSettingsService,
	) {
		super();
		this.accountStatusContext = CONTEXT_DEFAULT_ACCOUNT_STATE.bindTo(contextKeyService);
		const aiDisabled = observableConfigValue<boolean>(ChatAIDisabledSettingId, false, configurationService);
		this.mcpRegistryToken = derived(this, reader => aiDisabled.read(reader) ? CancellationToken.Cancelled : cancelOnDispose(reader.store));
		const cachedAccountData = this.getCachedAccountData();
		this._policyData = cachedAccountData?.accountPolicyData ?? null;
		this._copilotTokenInfo = cachedAccountData?.copilotTokenInfo ?? null;
		this._managedSettingsCompatibilityError = cachedAccountData?.accountPolicyData.managedSettingsCompatibilityError ?? null;
		this.updateManagedSettingsFreshnessRequirement(
			this.nativeManagedSettingsService.managedSettings,
			this.getCachedServerManagedSettings(this.getDefaultAccountAuthenticationProvider()),
			this.fileManagedSettingsService.managedSettings
		);
		this._register(this.nativeManagedSettingsService.onDidChangeManagedSettings(() => this.onManagedSettingsSourceChanged()));
		this._register(this.fileManagedSettingsService.onDidChangeManagedSettings(() => this.onManagedSettingsSourceChanged()));
		this.initPromise = this.init()
			.finally(() => {
				this.telemetryService.publicLog2<DefaultAccountStatusTelemetry, DefaultAccountStatusTelemetryClassification>('defaultaccount:status', { status: this.defaultAccount ? 'available' : 'unavailable', initial: true });
				this.initialized = true;
			});
		this._register(runOnChange(this.mcpRegistryToken, async token => {
			await this.initPromise;
			// A pending update will see the new token. Replacing it would lose explicit refresh options.
			if (!token.isCancellationRequested && this.defaultAccount && this.policyData?.mcp && !this.pendingAccountUpdate) {
				await this.updateDefaultAccount();
			}
		}));
	}

	private getCachedAccountData(): ICachedAccountData | null {
		const cached = this.storageService.get(CACHED_POLICY_DATA_KEY, StorageScope.APPLICATION);
		if (cached) {
			try {
				const parsed = JSON.parse(cached);

				// TODO: Remove old format migration after August 2026.
				// Previously, the cache stored a flat IAccountPolicyData shape
				// (e.g. { accountId, policyData, ... }). We now wrap it inside
				// ICachedAccountData ({ accountPolicyData, copilotTokenInfo }).
				// This branch migrates the old flat format to the new shape and
				// re-stores it so subsequent reads use the new format directly.
				const { accountId, policyData, tokenEntitlementsFetchedAt, mcpRegistryDataFetchedAt, copilotTokenInfo } = parsed;
				if (accountId && policyData) {
					this.logService.debug('[DefaultAccount] Initializing with cached policy data (migrating old format)');
					const result: ICachedAccountData = { accountPolicyData: { accountId, policyData, tokenEntitlementsFetchedAt, mcpRegistryDataFetchedAt }, copilotTokenInfo };
					this.storageService.store(CACHED_POLICY_DATA_KEY, JSON.stringify(result), StorageScope.APPLICATION, StorageTarget.MACHINE);
					return result;
				}

				// New format
				const { accountPolicyData, copilotTokenInfo: wrappedCopilotTokenInfo } = parsed;
				if (accountPolicyData?.accountId && accountPolicyData?.policyData) {
					this.logService.debug('[DefaultAccount] Initializing with cached policy data');
					return { accountPolicyData, copilotTokenInfo: wrappedCopilotTokenInfo };
				}
			} catch (error) {
				this.logService.error('[DefaultAccount] Failed to parse cached policy data', getErrorMessage(error));
			}
		}
		return null;
	}

	private async init(): Promise<void> {
		// Skip initialization for classic web-no-remote (vscode.dev editor), but
		// still initialize for the agents web workbench (vscode.dev/agents) where
		// account state drives the title bar and the welcome walkthrough.
		if (isWeb && !this.environmentService.remoteAuthority && !this.environmentService.isSessionsWindow) {
			this.logService.debug('[DefaultAccount] Running in web without remote, skipping initialization');
			return;
		}

		// Wait until the default account authentication provider is available instead of
		// waiting for all installed extensions to be registered. In desktop remote
		// connections extensions are only registered after the connection is established,
		// so waiting for `whenInstalledExtensionsRegistered` can deadlock initialization.
		await this.whenDefaultAccountAuthenticationProviderAvailable();

		this.logService.debug('[DefaultAccount] Starting initialization');
		await this.doUpdateDefaultAccount();
		this.logService.debug('[DefaultAccount] Initialization complete');

		this._register(this.onDidChangeDefaultAccount(account => {
			this.telemetryService.publicLog2<DefaultAccountStatusTelemetry, DefaultAccountStatusTelemetryClassification>('defaultaccount:status', { status: account ? 'available' : 'unavailable', initial: false });
		}));

		this._register(this.authenticationService.onDidChangeSessions(e => {
			if (e.providerId === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID && this.isMicrosoftDefaultAccountEnabled()) {
				void this.onDidChangeMicrosoftSessions(e.event);
				return;
			}
			const defaultAccountProvider = this.getDefaultAccountAuthenticationProvider();
			if (e.providerId !== defaultAccountProvider.id) {
				return;
			}
			// Providers can atomically replace a session, so only removal-only events represent an immediate sign-out.
			const added = e.event.added?.length ?? 0;
			const removed = e.event.removed?.length ?? 0;
			const changed = e.event.changed?.length ?? 0;
			const currentSessionRemoved = this.defaultAccount !== null && (e.event.removed?.some(session => session.id === this.defaultAccount?.sessionId) ?? false);
			const hasReplacementCandidates = added > 0 || changed > 0;
			const clearDefaultAccount = currentSessionRemoved && !hasReplacementCandidates;
			const message = `[DefaultAccount] Authentication sessions changed: added=${added}, removed=${removed}, changed=${changed}, currentSessionRemoved=${currentSessionRemoved}, hasReplacementCandidates=${hasReplacementCandidates}, decision=${clearDefaultAccount ? 'clear' : 'reconcile'}`;
			if (currentSessionRemoved || (added > 0 && removed > 0)) {
				this.logService.info(message);
			} else {
				this.logService.trace(message);
			}
			if (clearDefaultAccount) {
				this.setDefaultAccount(null);
			} else {
				this.updateDefaultAccount();
			}
		}));

		this._register(this.authenticationExtensionsService.onDidChangeAccountPreference(async e => {
			const defaultAccountProvider = this.getDefaultAccountAuthenticationProvider();
			if (e.providerId !== defaultAccountProvider.id) {
				return;
			}
			this.logService.debug('[DefaultAccount] Account preference changed for default account provider, updating default account');
			this.updateDefaultAccount();
		}));

		// The stored choice is followed wherever it was changed. This window's own remember and forget also await the update, and both coincide in one throttled run.
		this._register(this.onDidChangeRememberedMicrosoftAccount(() => {
			if (!this.isMicrosoftDefaultAccountEnabled()) {
				return;
			}
			this.logService.debug('[DefaultAccount] Remembered Microsoft account changed, updating default account');
			this.updateDefaultAccount();
		}));

		let configuredProviderId = this.getDefaultAccountAuthenticationProvider().id;
		this._register(this.configurationService.onDidChangeConfiguration(() => {
			const providerId = this.getDefaultAccountAuthenticationProvider().id;
			if (providerId !== configuredProviderId) {
				configuredProviderId = providerId;
				this.logService.debug('[DefaultAccount] Authentication provider configuration changed, updating default account');
				this.updateDefaultAccount();
			}
		}));

		this._register(this.authenticationService.onDidRegisterAuthenticationProvider(e => {
			if (!this.isFollowedProviderRegistration(e.id)) {
				return;
			}
			this.logService.debug('[DefaultAccount] Default account provider registered, updating default account');
			this.updateDefaultAccount();
		}));

		this._register(this.authenticationService.onDidUnregisterAuthenticationProvider(e => {
			if (!this.isFollowedProviderRegistration(e.id)) {
				return;
			}
			this.logService.debug('[DefaultAccount] Default account provider unregistered, updating default account');
			this.updateDefaultAccount();
		}));

		this._register(this.hostService.onDidChangeFocus(focused => {
			if (focused) {
				this.refetchDefaultAccount();
			}
		}));
	}

	private async whenDefaultAccountAuthenticationProviderAvailable(): Promise<void> {
		const provider = this.getDefaultAccountAuthenticationProvider();

		this.logService.debug('[DefaultAccount] Waiting for default account authentication provider to be available.');
		const disposables = new DisposableStore();
		try {
			await new Promise<void>(resolve => {
				// Check if the provider is available.
				// If available, resolve immediately. Otherwise, wait for it to be declared or registered.
				if (this.isAccountProviderAvailable(provider)) {
					this.logService.debug('[DefaultAccount] Default account authentication provider is now available.');
					resolve();
					return;
				}

				// Resolve as soon as the default account authentication provider is declared or
				// registered, but wait no longer than installed extensions being registered.
				disposables.add(Event.any(this.authenticationService.onDidChangeDeclaredProviders, this.authenticationService.onDidRegisterAuthenticationProvider)(() => {
					if (this.isAccountProviderAvailable(provider)) {
						this.logService.debug('[DefaultAccount] Default account authentication provider is now available.');
						resolve();
					}
				}));

				// Explicitly activate the provider's extension so that the authentication
				// provider gets registered. In desktop remote connections extensions are only
				// registered after the connection is established, so without this the provider
				// would never become available.
				if (this.environmentService.remoteAuthority) {
					void this.authenticationService.getSessions(provider.id, undefined, {}, true);
				}

				this.extensionService.whenInstalledExtensionsRegistered().then(() => {
					disposables.dispose();
					this.logService.debug('[DefaultAccount] Installed extensions registered.');
					resolve();
				}, error => {
					this.logService.error('[DefaultAccount] Error while waiting for installed extensions to be registered', getErrorMessage(error));
					resolve();
				});
			});
		} finally {
			disposables.dispose();
		}
	}

	async refresh(options?: IDefaultAccountRefreshOptions): Promise<IDefaultAccount | null> {
		if (!this.initialized) {
			await this.initPromise;
			return this.defaultAccount;
		}

		this.logService.debug('[DefaultAccount] Refreshing default account');

		await this.updateDefaultAccount(options);
		return this.defaultAccount;
	}

	private async refetchDefaultAccount(): Promise<void> {
		if (this.accountDataPollScheduler.isScheduled()) {
			this.accountDataPollScheduler.cancel();
		}
		if (!this.hostService.hasFocus || !this._defaultAccount) {
			this.scheduleAccountDataPoll();
			this.logService.debug('[DefaultAccount] Skipping refetching default account. Host is not focused or default account is not set');
			return;
		}
		this.logService.debug('[DefaultAccount] Refetching default account');
		await this.updateDefaultAccount();
	}

	private async updateDefaultAccount(options?: IDefaultAccountRefreshOptions): Promise<void> {
		const update = () => {
			if (this.pendingAccountUpdate === update) {
				this.pendingAccountUpdate = undefined;
			}
			return this.doUpdateDefaultAccount(options);
		};
		this.pendingAccountUpdate = update;
		await this.updateThrottler.trigger(update);
	}

	private async doUpdateDefaultAccount(options?: IDefaultAccountRefreshOptions): Promise<void> {
		const currentSessionId = this.defaultAccount?.sessionId;
		try {
			const defaultAccount = await this.fetchDefaultAccount(options);
			if (currentSessionId && this.defaultAccount?.sessionId !== currentSessionId) {
				this.logService.info('[DefaultAccount] Discarding default account update because the current session changed while the update was in progress');
				return;
			}
			this.setDefaultAccount(defaultAccount);
			this.scheduleAccountDataPoll();
		} catch (error) {
			this.logService.error('[DefaultAccount] Error while updating default account', getErrorMessage(error));
			this.blockPendingManagedSettingsFreshness();
		}
	}

	private async fetchDefaultAccount(options?: IDefaultAccountRefreshOptions): Promise<IDefaultAccountData | null> {
		const defaultAccountProvider = this.getDefaultAccountAuthenticationProvider();
		this.logService.debug('[DefaultAccount] Default account provider ID:', defaultAccountProvider.id);
		const managedSettingsSources = await this.initializeManagedSettingsSources();
		const refreshRequirement = resolveForceRemoteSettingsRefresh(
			managedSettingsSources.nativeMdm,
			this.getCachedServerManagedSettings(defaultAccountProvider),
			managedSettingsSources.file
		);
		if (!refreshRequirement.effective) {
			this.setManagedSettingsFreshness(MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED);
		}

		if (this.isMicrosoftDefaultAccountEnabled() && this.isAccountProviderAvailable({ id: MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID })) {
			try {
				const microsoftAccount = await this.getMicrosoftDefaultAccount();
				if (microsoftAccount) {
					return await this.withLinkedGitHubAccount(microsoftAccount, managedSettingsSources, refreshRequirement, options);
				}
			} catch (error) {
				this.logService.error('[DefaultAccount] Error while reading the Microsoft default account', getErrorMessage(error));
				// A failed lookup is neither a sign-in nor a sign-out: keep the current account.
				// A GitHub account goes on to the GitHub path below, which resolves it together with its managed settings.
				const keptAccount = this._defaultAccount;
				if (!keptAccount || keptAccount.defaultAccount.authenticationProvider.id === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID) {
					this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
					return keptAccount;
				}
			}
		}

		if (!this.isAccountProviderAvailable(defaultAccountProvider)) {
			this.logService.info(`[DefaultAccount] Authentication provider is not available.`, defaultAccountProvider);
			this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
			return null;
		}

		return await this.getDefaultAccountForAuthenticationProvider(defaultAccountProvider, managedSettingsSources, refreshRequirement, options);
	}

	/**
	 * Returns a Microsoft account on GitHub Copilot with the entitlements and policy of its linked GitHub account.
	 * Without a linked answer it keeps the linked data of the same Microsoft session, or else returns the account alone.
	 */
	private async withLinkedGitHubAccount(
		microsoftAccount: IDefaultAccountData,
		managedSettingsSources: IManagedSettingsSources,
		refreshRequirement: ReturnType<typeof resolveForceRemoteSettingsRefresh>,
		options?: IDefaultAccountRefreshOptions
	): Promise<IDefaultAccountData> {
		if (microsoftAccount.defaultAccount.copilotService === 'github') {
			const provider = this.getDefaultAccountAuthenticationProvider();
			let sessions: readonly AuthenticationSession[] = [];
			try {
				const account = { id: microsoftAccount.accountId, label: microsoftAccount.defaultAccount.accountName };
				sessions = await this.authenticationService.getSessions(provider.id, this.defaultAccountConfig.authenticationProvider.scopes[0], { account }, true);
			} catch (error) {
				this.logService.error('[DefaultAccount] Failed to get the linked GitHub account', getErrorMessage(error));
			}
			const linked = sessions.length ? await this.getDefaultAccountFromAuthenticatedSessions(provider, [...sessions], options, managedSettingsSources) : null;
			if (linked) {
				const { authenticationProvider, accountName, sessionId, enterprise, entitlementsData } = linked.defaultAccount;
				return { ...linked, defaultAccount: { ...microsoftAccount.defaultAccount, entitlementsData, linkedGitHubAccount: { authenticationProvider, accountId: linked.accountId, accountName, sessionId, enterprise } } };
			}
			const kept = this._defaultAccount;
			if (kept?.defaultAccount.sessionId === microsoftAccount.defaultAccount.sessionId && asGitHubAccount(kept.defaultAccount)) {
				return kept;
			}
		}
		this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
		return microsoftAccount;
	}

	private isAccountProviderAvailable(accountProvider: Pick<IDefaultAccountAuthenticationProvider, 'id'>): boolean {
		return this.authenticationService.declaredProviders.some(p => p.id === accountProvider.id)
			|| this.authenticationService.isAuthenticationProviderRegistered(accountProvider.id);
	}

	private setDefaultAccount(account: IDefaultAccountData | null): void {
		if (equals(this._defaultAccount, account)) {
			return;
		}

		// Policy state changes only when a GitHub account, or a Microsoft account's linked GitHub account, is gained, replaced or lost.
		const hadGitHubAccount = !!asGitHubAccount(this._defaultAccount?.defaultAccount);
		this.logService.trace('[DefaultAccount] Updating default account:', account);
		if (account) {
			this._defaultAccount = account;
			if (asGitHubAccount(account.defaultAccount)) {
				this.setCopilotTokenInfo(account.copilotTokenInfo);
				this.setPolicyData(account.policyData);
				this.setManagedSettingsCompatibilityError(account.policyData?.managedSettingsCompatibilityError ?? null);
			} else if (hadGitHubAccount) {
				this.applyPolicyWithoutAccount();
			}
			this._onDidChangeDefaultAccount.fire(this._defaultAccount.defaultAccount);
			this.accountStatusContext.set(DefaultAccountStatus.Available);
			this.logService.debug('[DefaultAccount] Account status set to Available');
		} else {
			this._defaultAccount = null;
			if (hadGitHubAccount) {
				this.applyPolicyWithoutAccount();
			}
			this._onDidChangeDefaultAccount.fire(null);
			this.accountDataPollScheduler.cancel();
			this.accountStatusContext.set(DefaultAccountStatus.Unavailable);
			this.logService.debug('[DefaultAccount] Account status set to Unavailable');
		}
	}

	/**
	 * Applies the policy state for a window without a GitHub account: managed settings
	 * freshness is blocked when a refresh is required, and cached policy data is kept
	 * only while a server-delivered requirement is blocking.
	 */
	private applyPolicyWithoutAccount(): void {
		const refreshRequirement = resolveForceRemoteSettingsRefresh(
			this.nativeManagedSettingsService.managedSettings,
			this.getCachedServerManagedSettings(this.getDefaultAccountAuthenticationProvider()),
			this.fileManagedSettingsService.managedSettings
		);
		this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
		const retainedPolicyData = this._managedSettingsFreshness.state !== ManagedSettingsFreshnessState.NotRequired
			&& isManagedSettingsFreshnessBlocking(this._managedSettingsFreshness)
			&& this._managedSettingsFreshness.source === 'server'
			? this._policyData
			: null;
		this.setPolicyData(retainedPolicyData);
		this.setManagedSettingsCompatibilityError(null);
		this.setCopilotTokenInfo(null);
	}

	private setPolicyData(accountPolicyData: IAccountPolicyData | null): void {
		if (equals(this._policyData, accountPolicyData)) {
			return;
		}
		this._policyData = accountPolicyData;
		this.cachePolicyData(accountPolicyData);
		this._onDidChangePolicyData.fire(this._policyData?.policyData ?? null);
	}

	private setManagedSettingsCompatibilityError(error: IManagedSettingsCompatibilityError | null): void {
		if (equals(this._managedSettingsCompatibilityError, error)) {
			return;
		}
		this._managedSettingsCompatibilityError = error;
		this._onDidChangeManagedSettingsCompatibilityError.fire(error);
	}

	private setManagedSettingsFreshness(freshness: IManagedSettingsFreshness): void {
		if (equals(this._managedSettingsFreshness, freshness)) {
			return;
		}
		this._managedSettingsFreshness = freshness;
		this._onDidChangeManagedSettingsFreshness.fire(freshness);
	}

	private blockPendingManagedSettingsFreshness(): void {
		if (this._managedSettingsFreshness.state === ManagedSettingsFreshnessState.Pending) {
			this.setManagedSettingsFreshness({
				...this._managedSettingsFreshness,
				state: ManagedSettingsFreshnessState.Blocked,
				failure: ManagedSettingsFreshnessFailure.Network,
			});
		}
	}

	private updateManagedSettingsFreshnessRequirement(nativeMdm: ManagedSettingsData, server: ManagedSettingsData | undefined, file: ManagedSettingsData): void {
		const requirement = resolveForceRemoteSettingsRefresh(nativeMdm, server, file);
		this.setManagedSettingsFreshness(requirement.effective
			? { state: ManagedSettingsFreshnessState.Pending, source: requirement.source }
			: MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED);
	}

	private onManagedSettingsSourceChanged(): void {
		if (this.initialized) {
			void this.updateDefaultAccount();
		}
	}

	private async initializeManagedSettingsSources(): Promise<IManagedSettingsSources> {
		let nativeMdm = this.nativeManagedSettingsService.managedSettings;
		try {
			nativeMdm = await this.nativeManagedSettingsService.initialize();
		} catch (error) {
			this.logService.warn('[DefaultAccount] Failed to initialize native managed settings before resolving forceRemoteSettingsRefresh; using available values', getErrorMessage(error));
		}

		let file = this.fileManagedSettingsService.managedSettings;
		try {
			file = await this.fileManagedSettingsService.initialize();
		} catch (error) {
			this.logService.warn('[DefaultAccount] Failed to initialize file managed settings before resolving forceRemoteSettingsRefresh; using available values', getErrorMessage(error));
		}
		return { nativeMdm, file };
	}

	private blockManagedSettingsFreshnessWithoutToken(requirement: ReturnType<typeof resolveForceRemoteSettingsRefresh>): void {
		if (requirement.effective) {
			this.setManagedSettingsFreshness({
				state: ManagedSettingsFreshnessState.Blocked,
				source: requirement.source,
				failure: ManagedSettingsFreshnessFailure.NoToken,
			});
		}
	}

	private getCachedServerManagedSettings(authenticationProvider: IDefaultAccountAuthenticationProvider): ManagedSettingsData | undefined {
		return this.getScopedServerManagedSettings(this._policyData ?? undefined, authenticationProvider, this._policyData?.accountId);
	}

	private getScopedServerManagedSettings(accountPolicyData: IAccountPolicyData | undefined, authenticationProvider: IDefaultAccountAuthenticationProvider, accountId: string | undefined, sessionContext?: IAccountSessionContext): ManagedSettingsData | undefined {
		if (!accountPolicyData || accountPolicyData.accountId !== accountId) {
			return undefined;
		}
		const scope = accountPolicyData.managedSettingsScope;
		const managedSettingsUrl = this.getManagedSettingsUrl(sessionContext ?? this.getAccountSessionContext(undefined, authenticationProvider));
		if (scope && (scope.accountId !== accountId
			|| scope.authenticationProviderId !== authenticationProvider.id
			|| (managedSettingsUrl ? scope.endpointOrigin !== this.createManagedSettingsFreshnessScope(scope.accountId, authenticationProvider.id, managedSettingsUrl).endpointOrigin : false))) {
			return undefined;
		}
		return accountPolicyData.policyData.managedSettings;
	}

	private setCopilotTokenInfo(copilotTokenInfo: ICopilotTokenInfo | null): void {
		if (equals(this._copilotTokenInfo, copilotTokenInfo)) {
			return;
		}
		this._copilotTokenInfo = copilotTokenInfo;
		this._onDidChangeCopilotTokenInfo.fire(this._copilotTokenInfo);
	}

	private cachePolicyData(accountPolicyData: IAccountPolicyData | null): void {
		if (accountPolicyData) {
			this.logService.debug('[DefaultAccount] Caching policy data for account:', accountPolicyData.accountId);
			const cachedAccountData: ICachedAccountData = {
				accountPolicyData,
				copilotTokenInfo: this._copilotTokenInfo ?? undefined,
			};
			this.storageService.store(CACHED_POLICY_DATA_KEY, JSON.stringify(cachedAccountData), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.logService.debug('[DefaultAccount] Removing cached policy data');
			this.storageService.remove(CACHED_POLICY_DATA_KEY, StorageScope.APPLICATION);
		}
	}

	private scheduleAccountDataPoll(): void {
		if (!this._defaultAccount) {
			return;
		}
		this.accountDataPollScheduler.schedule(ACCOUNT_DATA_POLL_INTERVAL_MS);
	}

	private extractFromToken(token: string): Map<string, string> {
		const result = parseCopilotTokenFields(token);
		this.logService.debug(`[DefaultAccount] extractFromToken: ${JSON.stringify(Object.fromEntries(result))}`);
		return result;
	}

	private async getDefaultAccountForAuthenticationProvider(
		authenticationProvider: IDefaultAccountAuthenticationProvider,
		managedSettingsSources: IManagedSettingsSources,
		refreshRequirement: ReturnType<typeof resolveForceRemoteSettingsRefresh>,
		options?: IDefaultAccountRefreshOptions
	): Promise<IDefaultAccountData | null> {
		try {
			this.logService.debug('[DefaultAccount] Getting Default Account from authenticated sessions for provider:', authenticationProvider.id);
			const sessions = await this.findMatchingProviderSession(authenticationProvider.id, this.defaultAccountConfig.authenticationProvider.scopes);

			if (!sessions?.length) {
				this.logService.debug('[DefaultAccount] No matching session found for provider:', authenticationProvider.id);
				this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
				return null;
			}
			return this.getDefaultAccountFromAuthenticatedSessions(authenticationProvider, sessions, options, managedSettingsSources);
		} catch (error) {
			this.logService.error('[DefaultAccount] Failed to get default account for provider:', authenticationProvider.id, getErrorMessage(error));
			// A failed lookup (for example while an extension host restart re-registers the provider) is not a sign-out.
			// Keep the known account with its policy and freshness; session removals still clear it through onDidChangeSessions.
			if (this._defaultAccount?.defaultAccount.authenticationProvider.id === authenticationProvider.id) {
				this.logService.info('[DefaultAccount] Keeping the current default account after the session lookup failed');
				return this._defaultAccount;
			}
			this.blockManagedSettingsFreshnessWithoutToken(refreshRequirement);
			return null;
		}
	}

	private async getDefaultAccountFromAuthenticatedSessions(
		authenticationProvider: IDefaultAccountAuthenticationProvider,
		sessions: AuthenticationSession[],
		options?: IDefaultAccountRefreshOptions,
		managedSettingsSources?: IManagedSettingsSources
	): Promise<IDefaultAccountData | null> {
		try {
			const sessionContext = this.getAccountSessionContext(sessions[0], authenticationProvider);
			if (authenticationProvider.enterprise && !sessionContext.enterpriseUri) {
				this.logService.warn('[DefaultAccount] Cannot resolve the selected enterprise session authorization server');
				return null;
			}
			const accountId = sessions[0].account.id;
			const enterpriseUri = sessionContext.enterpriseUri ? extUri.getComparisonKey(sessionContext.enterpriseUri) : undefined;
			const accountPolicyData = this._policyData?.accountId === accountId && this._policyData.enterpriseUri === enterpriseUri ? this._policyData : undefined;
			const sources = managedSettingsSources ?? await this.initializeManagedSettingsSources();
			const requirement = resolveForceRemoteSettingsRefresh(
				sources.nativeMdm,
				this.getScopedServerManagedSettings(accountPolicyData, authenticationProvider, accountId, sessionContext),
				sources.file
			);
			const managedSettingsUrl = this.getManagedSettingsUrl(sessionContext);
			const scope = managedSettingsUrl
				? this.createManagedSettingsFreshnessScope(accountId, authenticationProvider.id, managedSettingsUrl)
				: undefined;
			if (!requirement.effective) {
				this.setManagedSettingsFreshness(MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED);
			} else if ((!scope || !isManagedSettingsFreshnessSatisfiedFor(this._managedSettingsFreshness, scope)) && this.canRequestManagedSettings(options, scope)) {
				this.setManagedSettingsFreshness({
					state: ManagedSettingsFreshnessState.Pending,
					source: requirement.source,
					scope,
				});
			}

			const entitlementsResult = await this.getEntitlements(sessions, accountPolicyData, options, sessionContext);
			const entitlementsData = entitlementsResult?.data;
			const entitlementsFetchedAt = entitlementsResult?.fetchedAt;
			const [tokenEntitlementsResult, managedSettingsResult] = await Promise.all([
				entitlementsData?.chat_enabled ? this.getTokenEntitlements(sessions, accountPolicyData, options, sessionContext) : undefined,
				entitlementsData?.chat_enabled || requirement.effective
					? this.getManagedSettings(sessions, accountPolicyData, options, authenticationProvider, sources, requirement, sessionContext)
					: undefined,
			]);

			const tokenEntitlementsFetchedAt: number | undefined = tokenEntitlementsResult?.fetchedAt;
			const managedSettingsFetchedAt: number | undefined = managedSettingsResult?.fetchedAt;
			const managedSettingsScope = managedSettingsResult?.scope ?? accountPolicyData?.managedSettingsScope;
			const managedSettingsCompatibilityError = managedSettingsResult
				? managedSettingsResult.compatibilityError
				: this._managedSettingsCompatibilityError;
			let mcpRegistryDataFetchedAt: number | undefined;
			let policyData: Mutable<IPolicyData> | undefined = accountPolicyData?.policyData ? { ...accountPolicyData.policyData } : undefined;
			if (entitlementsData) {
				policyData = policyData ?? {};
				policyData.cloud_session_storage_enabled = entitlementsData.cloud_session_storage_enabled;
			}
			if (tokenEntitlementsResult?.data) {
				const tokenEntitlementsData = tokenEntitlementsResult.data;
				policyData = policyData ?? {};
				policyData.chat_agent_enabled = tokenEntitlementsData.policyData.chat_agent_enabled;
				policyData.chat_preview_features_enabled = tokenEntitlementsData.policyData.chat_preview_features_enabled;
				policyData.mcp = tokenEntitlementsData.policyData.mcp;
				if (policyData.mcp) {
					const mcpRegistryResult = await this.getMcpRegistryProvider(sessions, accountPolicyData, options, sessionContext);
					if (mcpRegistryResult) {
						mcpRegistryDataFetchedAt = mcpRegistryResult.fetchedAt;
						policyData.mcpRegistryUrl = mcpRegistryResult.data?.url;
						policyData.mcpAccess = mcpRegistryResult.data?.registry_access;
					} else {
						// A skipped or failed fetch neither withdraws the cached registry policy nor refreshes its timestamp.
						mcpRegistryDataFetchedAt = accountPolicyData?.mcpRegistryDataFetchedAt;
					}
				} else {
					policyData.mcpRegistryUrl = undefined;
					policyData.mcpAccess = undefined;
				}
			}
			if (managedSettingsResult?.data) {
				policyData = { ...(policyData ?? {}), ...managedSettingsResult.data };
			}

			const defaultAccount: IDefaultAccount = {
				authenticationProvider,
				accountId,
				accountName: sessions[0].account.label,
				sessionId: sessions[0].id,
				enterprise: authenticationProvider.enterprise || sessions[0].account.label.includes('_'),
				entitlementsData,
			};
			this.logService.debug('[DefaultAccount] Successfully created default account for provider:', authenticationProvider.id);
			const accountPolicyResult: IAccountPolicyData | null = policyData || entitlementsFetchedAt
				? {
					accountId,
					enterpriseUri,
					policyData: policyData ?? {},
					entitlementsFetchedAt,
					tokenEntitlementsFetchedAt,
					mcpRegistryDataFetchedAt,
					managedSettingsFetchedAt,
					managedSettingsScope,
					managedSettingsCompatibilityError: managedSettingsCompatibilityError ?? undefined,
				}
				: null;
			return {
				defaultAccount,
				accountId,
				enterpriseUri: sessionContext.enterpriseUri,
				policyData: accountPolicyResult,
				copilotTokenInfo: tokenEntitlementsResult?.data?.copilotTokenInfo ?? null,
			};
		} catch (error) {
			this.logService.error('[DefaultAccount] Failed to create default account for provider:', authenticationProvider.id, getErrorMessage(error));
			this.blockPendingManagedSettingsFreshness();
			return null;
		}
	}

	private async findMatchingProviderSession(authProviderId: string, allScopes: string[][]): Promise<AuthenticationSession[] | undefined> {
		const sessions = await this.getSessions(authProviderId);
		const matchingSessions = sessions.filter(session => {
			this.logService.debug('[DefaultAccount] Checking session with scopes', session.scopes);
			return allScopes.some(scopes => this.scopesMatch(session.scopes, scopes));
		});
		return matchingSessions.length > 0 ? matchingSessions : undefined;
	}

	private async getSessions(authProviderId: string): Promise<readonly AuthenticationSession[]> {
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				let preferredAccount: AuthenticationSessionAccount | undefined;
				let preferredAccountName: string | undefined;
				for (const preferredExtension of this.defaultAccountConfig.preferredExtensions) {
					preferredAccountName = this.authenticationExtensionsService.getAccountPreference(preferredExtension, authProviderId);
					if (preferredAccountName) {
						break;
					}
				}
				for (const account of await this.authenticationService.getAccounts(authProviderId)) {
					if (account.label === preferredAccountName) {
						preferredAccount = account;
						break;
					}
				}

				return await this.authenticationService.getSessions(authProviderId, undefined, { account: preferredAccount }, true);
			} catch (error) {
				this.logService.warn(`[DefaultAccount] Attempt ${attempt} to get sessions failed:`, getErrorMessage(error));
				if (attempt === 3) {
					throw error;
				}
				await timeout(500);
			}
		}
		throw new Error('Unable to get sessions after multiple attempts');
	}

	private scopesMatch(scopes: ReadonlyArray<string>, expectedScopes: string[]): boolean {
		return expectedScopes.every(scope => scopes.includes(scope));
	}

	private async getTokenEntitlements(sessions: AuthenticationSession[], accountPolicyData: IAccountPolicyData | undefined, options?: IDefaultAccountRefreshOptions, sessionContext = this.getAccountSessionContext(sessions[0])): Promise<{ data: { policyData: Partial<IPolicyData>; copilotTokenInfo: ICopilotTokenInfo } | undefined; fetchedAt: number }> {
		if (!options?.forceRefresh && accountPolicyData?.tokenEntitlementsFetchedAt && !this.isDataStale(accountPolicyData.tokenEntitlementsFetchedAt)) {
			this.logService.debug('[DefaultAccount] Using last fetched token entitlements data');
			return { data: { policyData: accountPolicyData.policyData, copilotTokenInfo: this._copilotTokenInfo ?? {} }, fetchedAt: accountPolicyData.tokenEntitlementsFetchedAt };
		}
		const data = await this.requestTokenEntitlements(sessions, sessionContext);
		return { data, fetchedAt: Date.now() };
	}

	private async requestTokenEntitlements(sessions: AuthenticationSession[], sessionContext = this.getAccountSessionContext(sessions[0])): Promise<{ policyData: Partial<IPolicyData>; copilotTokenInfo: ICopilotTokenInfo } | undefined> {
		const tokenEntitlementsUrl = this.getTokenEntitlementUrl(sessionContext);
		if (!tokenEntitlementsUrl) {
			this.logService.debug('[DefaultAccount] No token entitlements URL found');
			return undefined;
		}

		this.logService.debug('[DefaultAccount] Fetching token entitlements from:', tokenEntitlementsUrl);
		const response = await this.request(tokenEntitlementsUrl, 'GET', undefined, sessions, CancellationToken.None, 'defaultAccount.tokenEntitlements', { sessionContext });
		if (!response) {
			return undefined;
		}

		if (response.res.statusCode && response.res.statusCode !== 200) {
			this.logService.trace(`[DefaultAccount] unexpected status code ${response.res.statusCode} while fetching token entitlements`);
			return undefined;
		}

		try {
			const chatData = await asJson<ITokenEntitlementsResponse>(response);
			if (chatData) {
				const tokenMap = this.extractFromToken(chatData.token);
				return {
					policyData: {
						// Editor preview features are disabled if the flag is present and set to 0
						chat_preview_features_enabled: tokenMap.get('editor_preview_features') !== '0',
						chat_agent_enabled: tokenMap.get('agent_mode') !== '0',
						// MCP is only enabled if the flag is explicitly present and set to 1
						mcp: tokenMap.get('mcp') === '1',
					},
					copilotTokenInfo: {
						sn: tokenMap.get('sn'),
						fcv1: tokenMap.get('fcv1'),
						st: tokenMap.get('st'),
					},
				};
			}
			this.logService.error('Failed to fetch token entitlements', 'No data returned');
		} catch (error) {
			this.logService.error('Failed to fetch token entitlements', getErrorMessage(error));
		}

		return undefined;
	}

	private async getEntitlements(sessions: AuthenticationSession[], accountPolicyData: IAccountPolicyData | undefined, options?: IDefaultAccountRefreshOptions, sessionContext = this.getAccountSessionContext(sessions[0])): Promise<{ data: IEntitlementsData | undefined | null; fetchedAt: number | undefined }> {
		const accountId = sessions[0].account.id;
		const existingData = this._defaultAccount?.accountId === accountId
			&& extUri.isEqual(this._defaultAccount.enterpriseUri, sessionContext.enterpriseUri)
			? this._defaultAccount.defaultAccount.entitlementsData : undefined;
		if (!options?.forceRefresh && !options?.refreshEntitlements && existingData && accountPolicyData?.entitlementsFetchedAt && !this.isDataStale(accountPolicyData.entitlementsFetchedAt)) {
			this.logService.debug('[DefaultAccount] Using last fetched entitlements data');
			return { data: existingData, fetchedAt: accountPolicyData.entitlementsFetchedAt };
		}

		const entitlementUrl = this.getEntitlementUrl(sessionContext);
		if (!entitlementUrl) {
			this.logService.debug('[DefaultAccount] No chat entitlements URL found');
			return { data: undefined, fetchedAt: undefined };
		}

		this.logService.debug('[DefaultAccount] Fetching entitlements from:', entitlementUrl);
		const response = await this.request(entitlementUrl, 'GET', undefined, sessions, CancellationToken.None, 'defaultAccount.entitlements', { sessionContext });
		if (!response) {
			return { data: undefined, fetchedAt: Date.now() };
		}

		if (response.res.statusCode && response.res.statusCode !== 200) {
			this.logService.trace(`[DefaultAccount] unexpected status code ${response.res.statusCode} while fetching entitlements`);
			const data = (
				response.res.statusCode === 401 || 	// oauth token being unavailable (expired/revoked)
				response.res.statusCode === 404		// missing scopes/permissions, service pretends the endpoint doesn't exist
			) ? null : undefined;
			return { data, fetchedAt: Date.now() };
		}

		try {
			const data = await asJson<IEntitlementsData>(response);
			if (data) {
				return { data, fetchedAt: Date.now() };
			}
			this.logService.error('[DefaultAccount] Failed to fetch entitlements', 'No data returned');
		} catch (error) {
			this.logService.error('[DefaultAccount] Failed to fetch entitlements', getErrorMessage(error));
		}
		return { data: undefined, fetchedAt: Date.now() };
	}

	private async getMcpRegistryProvider(sessions: AuthenticationSession[], accountPolicyData: IAccountPolicyData | undefined, options?: IDefaultAccountRefreshOptions, sessionContext = this.getAccountSessionContext(sessions[0])): Promise<{ data: IMcpRegistryProvider | null; fetchedAt: number } | undefined> {
		const token = this.mcpRegistryToken.get();
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (!options?.forceRefresh && accountPolicyData?.mcpRegistryDataFetchedAt && !this.isDataStale(accountPolicyData.mcpRegistryDataFetchedAt)) {
			this.logService.debug('[DefaultAccount] Using last fetched MCP registry data');
			const data = accountPolicyData.policyData.mcpRegistryUrl && accountPolicyData.policyData.mcpAccess ? { url: accountPolicyData.policyData.mcpRegistryUrl, registry_access: accountPolicyData.policyData.mcpAccess } : null;
			return { data, fetchedAt: accountPolicyData.mcpRegistryDataFetchedAt };
		}
		const data = await this.requestMcpRegistryProvider(sessions, token, sessionContext);
		return !token.isCancellationRequested && !isUndefined(data) ? { data, fetchedAt: Date.now() } : undefined;
	}

	private async requestMcpRegistryProvider(sessions: AuthenticationSession[], token: CancellationToken, sessionContext = this.getAccountSessionContext(sessions[0])): Promise<IMcpRegistryProvider | null | undefined> {
		const mcpRegistryDataUrl = this.getMcpRegistryDataUrl(sessionContext);
		if (!mcpRegistryDataUrl) {
			this.logService.debug('[DefaultAccount] No MCP registry data URL found');
			return null;
		}

		this.logService.debug('[DefaultAccount] Fetching MCP registry data from:', mcpRegistryDataUrl);
		const response = await this.request(mcpRegistryDataUrl, 'GET', undefined, sessions, token, 'defaultAccount.mcpRegistryProvider', { sessionContext });
		if (!response) {
			return undefined;
		}

		if (!isSuccess(response)) {
			// Only a 404 means no organization or enterprise registry policy applies to the user. A 403 means MCP was
			// disabled for the user (enforced separately through the token's `mcp` flag) or rate limiting, and 401/429/5xx
			// are failures; none of them withdraw a registry restriction.
			if (response.res.statusCode === 404) {
				this.logService.debug('[DefaultAccount] Received 404 for MCP registry data, treating as no registry available.');
				return null;
			}
			this.logService.debug(`[DefaultAccount] unexpected status code ${response.res.statusCode} while fetching MCP registry data`);
			return undefined;
		}

		try {
			const data = await asJson<IMcpRegistryResponse>(response);
			if (data) {
				this.logService.debug('Fetched MCP registry providers', data.mcp_registries);
				return data.mcp_registries[0] ?? null;
			}
			this.logService.debug('No MCP registry providers content found in response');
			return null;
		} catch (error) {
			this.logService.error('Failed to fetch MCP registry providers', getErrorMessage(error));
			return undefined;
		}
	}

	private async getManagedSettings(
		sessions: AuthenticationSession[],
		accountPolicyData: IAccountPolicyData | undefined,
		options?: IDefaultAccountRefreshOptions,
		authenticationProvider = this.getDefaultAccountAuthenticationProvider(),
		managedSettingsSources?: IManagedSettingsSources,
		refreshRequirement?: ReturnType<typeof resolveForceRemoteSettingsRefresh>,
		sessionContext = this.getAccountSessionContext(sessions[0], authenticationProvider)
	): Promise<{ data: Partial<IPolicyData> | undefined; fetchedAt: number | undefined; scope: IManagedSettingsFreshnessScope | undefined; compatibilityError: IManagedSettingsCompatibilityError | null }> {
		const accountId = sessions[0].account.id;
		const sources = managedSettingsSources ?? await this.initializeManagedSettingsSources();
		const requirement = refreshRequirement ?? resolveForceRemoteSettingsRefresh(
			sources.nativeMdm,
			this.getScopedServerManagedSettings(accountPolicyData, authenticationProvider, accountId, sessionContext),
			sources.file
		);
		const cachedManagedSettings = accountPolicyData?.managedSettingsFetchedAt !== undefined && !this.isDataStale(accountPolicyData.managedSettingsFetchedAt)
			? {
				data: {
					managedSettings: accountPolicyData.policyData.managedSettings,
				},
				fetchedAt: accountPolicyData.managedSettingsFetchedAt,
			}
			: undefined;
		const managedSettingsUrl = this.getManagedSettingsUrl(sessionContext);
		if (!managedSettingsUrl) {
			this.logService.debug('[DefaultAccount] No managed settings URL configured; skipping enterprise policy fetch');
			this._managedSettingsFetchStatus = 'no-url';
			if (requirement.effective) {
				this.setManagedSettingsFreshness({
					state: ManagedSettingsFreshnessState.Blocked,
					source: requirement.source,
					failure: ManagedSettingsFreshnessFailure.NoUrl,
				});
			}
			const retained = requirement.effective
				? { data: { managedSettings: accountPolicyData?.policyData.managedSettings }, fetchedAt: accountPolicyData?.managedSettingsFetchedAt }
				: cachedManagedSettings;
			return {
				data: retained?.data,
				fetchedAt: retained?.fetchedAt,
				scope: accountPolicyData?.managedSettingsScope,
				compatibilityError: this._managedSettingsCompatibilityError,
			};
		}

		const scope = this.createManagedSettingsFreshnessScope(accountId, authenticationProvider.id, managedSettingsUrl);
		const cachedScope = accountPolicyData?.managedSettingsScope;
		// Only reuse a cache captured for the current provider and endpoint (a legacy cache with no recorded
		// scope is trusted), so a previous GitHub Enterprise host's policy is not applied after a scope switch.
		const cacheScopeMatches = !cachedScope || this.getManagedSettingsScopeKey(cachedScope) === this.getManagedSettingsScopeKey(scope);
		const scopedManagedSettings = cacheScopeMatches ? accountPolicyData?.policyData.managedSettings : undefined;
		const scopedManagedSettingsFetchedAt = cacheScopeMatches ? accountPolicyData?.managedSettingsFetchedAt : undefined;
		const scopedCachedManagedSettings = cacheScopeMatches ? cachedManagedSettings : undefined;
		if (requirement.effective && !this.canRequestManagedSettings(options, scope)) {
			this.logService.debug('[DefaultAccount] Skipping automatic managed settings retry after a prior failure');
			const failedFreshness = this.failedManagedSettingsFreshness.get(this.getManagedSettingsScopeKey(scope));
			if (failedFreshness) {
				this.setManagedSettingsFreshness({ ...failedFreshness, source: requirement.source });
			}
			return {
				data: { managedSettings: scopedManagedSettings },
				fetchedAt: scopedManagedSettingsFetchedAt,
				scope,
				compatibilityError: this._managedSettingsCompatibilityError,
			};
		}
		const freshnessSatisfied = requirement.effective && isManagedSettingsFreshnessSatisfiedFor(this._managedSettingsFreshness, scope);
		// When forceRemoteSettingsRefresh is effective, reuse also requires this scope's freshness to be
		// satisfied; an outstanding compatibility error always forces revalidation.
		if (!options?.forceRefresh && !options?.retryManagedSettings && scopedCachedManagedSettings && (!requirement.effective || freshnessSatisfied) && !this._managedSettingsCompatibilityError) {
			this.logService.debug('[DefaultAccount] Using last fetched managed settings data');
			return { ...scopedCachedManagedSettings, scope, compatibilityError: this._managedSettingsCompatibilityError };
		}

		const lastAttemptAt = Date.now();
		// Keep the accepted policy active during a same-scope refresh; failures below still close the gate.
		if (requirement.effective && !freshnessSatisfied) {
			this.setManagedSettingsFreshness({
				state: ManagedSettingsFreshnessState.Pending,
				source: requirement.source,
				scope,
				lastAttemptAt,
			});
		}
		const sharedBackoffActive = Date.now() < this._rateLimitBackoffUntil;
		const result = await this.requestManagedSettings(requirement.effective ? [sessions[0]] : sessions, managedSettingsUrl, sessionContext);
		if (requirement.effective && !sharedBackoffActive) {
			this.updateFailedManagedSettingsFreshness(scope, requirement.source, result, lastAttemptAt);
		}
		switch (result.kind) {
			case 'success': {
				const fetchedAt = Date.now();
				this.resolveManagedSettingsFreshnessAfterSuccess(result.data.managedSettings, scope, lastAttemptAt, fetchedAt);
				return { data: result.data, fetchedAt, scope, compatibilityError: null };
			}
			case 'noSettings': {
				const fetchedAt = Date.now();
				this.resolveManagedSettingsFreshnessAfterSuccess(undefined, scope, lastAttemptAt, fetchedAt);
				return { data: { managedSettings: undefined }, fetchedAt, scope, compatibilityError: null };
			}
			case 'updateRequired':
				if (requirement.effective) {
					this.setManagedSettingsFreshness({
						state: ManagedSettingsFreshnessState.Blocked,
						source: requirement.source,
						scope,
						lastAttemptAt,
						failure: ManagedSettingsFreshnessFailure.UpdateRequired,
					});
				}
				return {
					data: requirement.effective ? { managedSettings: scopedManagedSettings } : { managedSettings: undefined },
					fetchedAt: requirement.effective ? scopedManagedSettingsFetchedAt : Date.now(),
					scope,
					compatibilityError: result.error,
				};
			case 'network':
			case 'rateLimited':
			case 'httpError':
			case 'malformed': {
				if (requirement.effective) {
					this.setManagedSettingsFreshness(this.toBlockedManagedSettingsFreshness(requirement.source, result, lastAttemptAt, scope));
					return {
						data: { managedSettings: scopedManagedSettings },
						fetchedAt: scopedManagedSettingsFetchedAt,
						scope,
						compatibilityError: this._managedSettingsCompatibilityError,
					};
				}
				// A failed fetch (including a 401/403, which may be transient) is not evidence that policy was withdrawn:
				// keep the last successful response even once stale, with its original timestamp so the failure does not
				// count as a refresh and it is still refetched.
				const retained = this._managedSettingsCompatibilityError
					? undefined
					: { data: { managedSettings: scopedManagedSettings }, fetchedAt: scopedManagedSettingsFetchedAt };
				return {
					data: { managedSettings: retained?.data.managedSettings },
					fetchedAt: retained?.fetchedAt,
					scope,
					compatibilityError: this._managedSettingsCompatibilityError,
				};
			}
		}
	}

	private createManagedSettingsFreshnessScope(accountId: string, authenticationProviderId: string, managedSettingsUrl: string): IManagedSettingsFreshnessScope {
		let endpointOrigin = managedSettingsUrl;
		try {
			endpointOrigin = new URL(managedSettingsUrl).origin;
		} catch {
			// Preserve a stable scope for a malformed product endpoint; the request will report the failure.
		}
		return {
			accountId,
			authenticationProviderId,
			endpointOrigin,
		};
	}

	private resolveManagedSettingsFreshnessAfterSuccess(
		server: ManagedSettingsData | undefined,
		scope: IManagedSettingsFreshnessScope,
		lastAttemptAt: number,
		satisfiedAt: number
	): void {
		const freshRequirement = resolveForceRemoteSettingsRefresh(
			this.nativeManagedSettingsService.managedSettings,
			server,
			this.fileManagedSettingsService.managedSettings
		);
		this.setManagedSettingsFreshness(freshRequirement.effective
			? {
				state: ManagedSettingsFreshnessState.Satisfied,
				source: freshRequirement.source,
				scope,
				lastAttemptAt,
				satisfiedAt,
			}
			: MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED);
	}

	private toBlockedManagedSettingsFreshness(
		source: ManagedSettingsChannel,
		result: Extract<ManagedSettingsRequestResult, { kind: 'network' | 'rateLimited' | 'httpError' | 'malformed' }>,
		lastAttemptAt: number,
		scope?: IManagedSettingsFreshnessScope
	): ManagedSettingsBlockedFreshness {
		switch (result.kind) {
			case 'network':
				return { state: ManagedSettingsFreshnessState.Blocked, source, scope, lastAttemptAt, failure: ManagedSettingsFreshnessFailure.Network };
			case 'rateLimited':
				return { state: ManagedSettingsFreshnessState.Blocked, source, scope, lastAttemptAt, failure: ManagedSettingsFreshnessFailure.RateLimited };
			case 'httpError':
				return { state: ManagedSettingsFreshnessState.Blocked, source, scope, lastAttemptAt, failure: ManagedSettingsFreshnessFailure.HttpError, httpStatus: result.status };
			case 'malformed':
				return { state: ManagedSettingsFreshnessState.Blocked, source, scope, lastAttemptAt, failure: ManagedSettingsFreshnessFailure.Malformed };
		}
	}

	private async requestManagedSettings(sessions: AuthenticationSession[], managedSettingsUrl: string, sessionContext = this.getAccountSessionContext(sessions[0])): Promise<ManagedSettingsRequestResult> {
		const requestUrl = appendManagedSettingsClientIdentity(managedSettingsUrl, this.productService);
		this.logService.debug('[DefaultAccount] Fetching managed settings from:', requestUrl);
		const rateLimitBackoffActive = Date.now() < this._rateLimitBackoffUntil;
		const response = await this.request(requestUrl, 'GET', undefined, sessions, CancellationToken.None, 'defaultAccount.managedSettings', {
			requestTimeoutMs: MANAGED_SETTINGS_REQUEST_TIMEOUT_MS,
			retryNotFound: false,
			sessionContext,
		});
		if (!response) {
			this.logService.debug('[DefaultAccount] Managed settings fetch returned no response (network error, all selected sessions rejected, or active rate-limit backoff); falling back to local-only policy');
			this.reportManagedSettingsOutcome('no-response', rateLimitBackoffActive);
			return rateLimitBackoffActive ? { kind: 'rateLimited' } : { kind: 'network' };
		}

		const status = response.res.statusCode ?? 0;
		if (status === 404) {
			this.reportManagedSettingsOutcome(status, rateLimitBackoffActive);
			return { kind: 'noSettings' };
		}
		if (status === 466) {
			const error = await this.readManagedSettingsCompatibilityError(response);
			this.setManagedSettingsCompatibilityError(error);
			this.reportManagedSettingsOutcome(status, rateLimitBackoffActive);
			return { kind: 'updateRequired', error };
		}
		if (this.isRateLimited(response)) {
			this.reportManagedSettingsOutcome(status, rateLimitBackoffActive);
			return { kind: 'rateLimited' };
		}

		if (!isSuccess(response)) {
			this.logService.warn(`[DefaultAccount] Managed settings fetch returned non-success status ${status}; falling back to local-only policy`);
			this.reportManagedSettingsOutcome(status, rateLimitBackoffActive);
			return { kind: 'httpError', status };
		}

		try {
			const data = await asJson<IManagedSettingsResponse>(response);
			this.logService.trace('[DefaultAccount] Managed settings raw response:', JSON.stringify(data ?? null));
			this._managedSettingsRawResponse = data ?? null;
			const adapted = adaptManagedSettings(data ?? {}, msg => this.logService.warn(msg));
			// An empty response (`{}`) is a successful "no policy file present" signal.
			const managedSettingsCount = adapted.managedSettings ? Object.keys(adapted.managedSettings).length : 0;
			if (managedSettingsCount === 0 && adapted.managedSettingsActive !== true) {
				this.logService.debug('[DefaultAccount] Managed settings fetched (empty response — no enterprise policy file present)');
			} else {
				this.logService.info('[DefaultAccount] Managed settings applied');
				this.logService.trace('[DefaultAccount] Managed settings payload:', JSON.stringify(adapted));
			}
			this.reportManagedSettingsOutcome('ok', rateLimitBackoffActive);
			return { kind: 'success', data: adapted };
		} catch (error) {
			this.logService.error('[DefaultAccount] Failed to parse managed settings response', getErrorMessage(error));
			this.reportManagedSettingsOutcome('parse-error', rateLimitBackoffActive);
			return { kind: 'malformed' };
		}
	}

	private canRequestManagedSettings(options?: IDefaultAccountRefreshOptions, scope?: IManagedSettingsFreshnessScope): boolean {
		return options?.retryManagedSettings === true
			|| scope === undefined
			|| !this.failedManagedSettingsFreshness.has(this.getManagedSettingsScopeKey(scope));
	}

	private updateFailedManagedSettingsFreshness(
		scope: IManagedSettingsFreshnessScope,
		source: ManagedSettingsChannel,
		result: ManagedSettingsRequestResult,
		lastAttemptAt: number
	): void {
		const scopeKey = this.getManagedSettingsScopeKey(scope);
		switch (result.kind) {
			case 'success':
			case 'noSettings':
				this.failedManagedSettingsFreshness.delete(scopeKey);
				break;
			case 'updateRequired': {
				this.failedManagedSettingsFreshness.set(scopeKey, {
					state: ManagedSettingsFreshnessState.Blocked,
					source,
					scope,
					lastAttemptAt,
					failure: ManagedSettingsFreshnessFailure.UpdateRequired,
				});
				break;
			}
			case 'network':
			case 'rateLimited':
			case 'httpError':
			case 'malformed': {
				this.failedManagedSettingsFreshness.set(scopeKey, this.toBlockedManagedSettingsFreshness(source, result, lastAttemptAt, scope));
				break;
			}
		}
	}

	private getManagedSettingsScopeKey(scope: IManagedSettingsFreshnessScope): string {
		return `${scope.authenticationProviderId}\n${scope.accountId}\n${scope.endpointOrigin}`;
	}

	private async readManagedSettingsCompatibilityError(response: IRequestContext): Promise<IManagedSettingsCompatibilityError> {
		try {
			const text = await asText(response);
			const body: unknown = text ? JSON.parse(text) : undefined;
			const parsed = parseManagedSettingsCompatibilityError(body);
			if (parsed) {
				return parsed;
			}
			this.logService.error('[DefaultAccount] Managed settings compatibility response did not contain the expected error code');
		} catch (error) {
			this.logService.error('[DefaultAccount] Failed to parse managed settings compatibility response', getErrorMessage(error));
		}
		return { errorCode: MANAGED_SETTINGS_UPDATE_REQUIRED_ERROR_CODE };
	}

	private reportManagedSettingsOutcome(status: Exclude<ManagedSettingsFetchStatus, null | 'no-url'>, rateLimitBackoffActive: boolean): void {
		this._managedSettingsFetchStatus = status;
		this.telemetryService.publicLog2<ManagedSettingsFetchTelemetry, ManagedSettingsFetchTelemetryClassification>('defaultaccount:managedSettings:fetch', {
			outcome: typeof status === 'number' ? `status:${status}` : status,
			rateLimitBackoffActive,
		});
	}

	/**
	 * Detects a rate-limited GitHub response. Mirrors the public-API check in
	 * `githubRepoFetcher.ts`:
	 * - Canonical `429 Too Many Requests`.
	 * - Primary quota exhaustion: `403` with `X-RateLimit-Remaining: 0`.
	 * - Secondary throttling: GitHub omits `X-RateLimit-Remaining` but sets
	 *   `Retry-After` (on a non-2xx response). We treat any non-success status
	 *   that carries `Retry-After` as a back-off signal.
	 */
	private isRateLimited(response: IRequestContext): boolean {
		const status = response.res.statusCode;
		if (status === 429) {
			return true;
		}
		if (status === 403 && readHeader(response.res.headers, 'x-ratelimit-remaining') === '0') {
			return true;
		}
		// Secondary rate limit: the server explicitly asks the client to wait,
		// regardless of which non-2xx code it returned with.
		if (!isSuccess(response) && readHeader(response.res.headers, 'retry-after') !== undefined) {
			return true;
		}
		return false;
	}

	private _rateLimitBackoffUntil = 0;

	private async request(url: string, type: 'GET', body: undefined, sessions: AuthenticationSession[], token: CancellationToken, callSite: string, options?: IAuthenticatedRequestOptions): Promise<IRequestContext | undefined>;
	private async request(url: string, type: 'POST', body: object, sessions: AuthenticationSession[], token: CancellationToken, callSite: string, options?: IAuthenticatedRequestOptions): Promise<IRequestContext | undefined>;
	private async request(url: string, type: 'GET' | 'POST', body: object | undefined, sessions: AuthenticationSession[], token: CancellationToken, callSite: string, options?: IAuthenticatedRequestOptions): Promise<IRequestContext | undefined> {
		if (Date.now() < this._rateLimitBackoffUntil) {
			const remainingSec = Math.ceil((this._rateLimitBackoffUntil - Date.now()) / 1000);
			this.logService.debug(`[DefaultAccount] Skipping request to ${url} — rate-limit backoff active for ${remainingSec}s more`);
			return undefined;
		}

		let lastResponse: IRequestContext | undefined;

		const sessionContext = options?.sessionContext ?? this.getAccountSessionContext(sessions[0]);
		for (const session of this.getSessionsForContext(sessions, sessionContext)) {
			if (token.isCancellationRequested) {
				return lastResponse;
			}

			try {
				const response = await this.requestService.request({
					type,
					url,
					data: type === 'POST' ? JSON.stringify(body) : undefined,
					disableCache: true,
					timeout: options?.requestTimeoutMs,
					headers: {
						'Authorization': `Bearer ${session.accessToken}`
					},
					callSite
				}, token);

				const status = response.res.statusCode;
				if (this.isRateLimited(response)) {
					const retryAfterSec = retryAfterFromHeaders(response.res.headers) ?? 60;
					this._rateLimitBackoffUntil = Date.now() + retryAfterSec * 1000;
					this.logService.warn(`[DefaultAccount] Rate limited by ${url} (status ${status}); backing off for ${retryAfterSec}s`);
					return response;
				}
				if (status === 401 || (status === 404 && options?.retryNotFound !== false)) {
					this.logService.debug(`[DefaultAccount] Received ${status} for URL ${url} with session ${session.id}, likely due to expired/revoked token or insufficient permissions.`, 'Trying next session if available.');
					lastResponse = response;
					continue; // try next session
				}

				return response;
			} catch (error) {
				if (!token.isCancellationRequested) {
					this.logService.error(`[DefaultAccount] request: error ${error}`, url);
				}
			}
		}

		if (!lastResponse) {
			this.logService.trace('[DefaultAccount]: No response received for request', url);
			return undefined;
		}

		return lastResponse;
	}

	private isDataStale(fetchedAt: number): boolean {
		return (Date.now() - fetchedAt) >= ACCOUNT_DATA_POLL_INTERVAL_MS;
	}

	private getEntitlementUrl(sessionContext: IAccountSessionContext): string | undefined {
		return this.getAccountUrl('/copilot_internal/user', this.defaultAccountConfig.entitlementUrl, sessionContext);
	}

	private getTokenEntitlementUrl(sessionContext: IAccountSessionContext): string | undefined {
		return this.getAccountUrl('/copilot_internal/v2/token', this.defaultAccountConfig.tokenEntitlementUrl, sessionContext);
	}

	private getMcpRegistryDataUrl(sessionContext: IAccountSessionContext): string | undefined {
		return this.getAccountUrl('/copilot/mcp_registry', this.defaultAccountConfig.mcpRegistryDataUrl, sessionContext);
	}

	private getManagedSettingsUrl(sessionContext: IAccountSessionContext): string | undefined {
		return this.getAccountUrl('/copilot_internal/managed_settings', this.defaultAccountConfig.managedSettingsUrl, sessionContext);
	}

	private getAccountUrl(path: string, defaultUrl: string, sessionContext: IAccountSessionContext): string | undefined {
		if (!sessionContext.authenticationProvider.enterprise) {
			return defaultUrl;
		}
		if (!sessionContext.enterpriseUri) {
			return undefined;
		}
		const enterpriseUrl = new URL(sessionContext.enterpriseUri.toString());
		return URI.parse(enterpriseUrl.origin).with({ authority: `api.${enterpriseUrl.host}`, path }).toString();
	}

	private getAccountSessionContext(session: AuthenticationSession | undefined, authenticationProvider = this.getDefaultAccountAuthenticationProvider()): IAccountSessionContext {
		return {
			authenticationProvider,
			enterpriseUri: authenticationProvider.enterprise ? getGitHubEnterpriseUri(session?.authorizationServer) : undefined,
		};
	}

	private getSessionsForContext(sessions: AuthenticationSession[], sessionContext: IAccountSessionContext): AuthenticationSession[] {
		if (!sessionContext.authenticationProvider.enterprise) {
			return sessions;
		}
		if (!sessionContext.enterpriseUri) {
			return [];
		}
		return sessions.filter(session => extUri.isEqual(this.getAccountSessionContext(session, sessionContext.authenticationProvider).enterpriseUri, sessionContext.enterpriseUri));
	}

	getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider {
		if (this.configurationService.getValue<string | undefined>(this.defaultAccountConfig.authenticationProvider.enterpriseProviderConfig) === this.defaultAccountConfig.authenticationProvider.enterprise.id) {
			return {
				...this.defaultAccountConfig.authenticationProvider.enterprise,
				enterprise: true
			};
		}
		return {
			...this.defaultAccountConfig.authenticationProvider.default,
			enterprise: false
		};
	}

	resolveGitHubUrl(path: string): string | undefined {
		const gitHubAccount = asGitHubAccount(this._defaultAccount?.defaultAccount);
		const authenticationProvider = gitHubAccount?.authenticationProvider ?? this.getDefaultAccountAuthenticationProvider();
		if (authenticationProvider.enterprise) {
			const enterpriseUri = this._defaultAccount?.enterpriseUri;
			if (!enterpriseUri) {
				return undefined;
			}
			const enterpriseUrl = new URL(enterpriseUri.toString());
			return `${enterpriseUrl.protocol}//${enterpriseUrl.host}/${path}`;
		}

		return `https://github.com/${path}`;
	}

	async signIn(options?: { additionalScopes?: readonly string[]; keepMinimalSignIn?: boolean;[key: string]: unknown }): Promise<IDefaultAccount | null> {
		const authProvider = this.getDefaultAccountAuthenticationProvider();
		if (!authProvider) {
			throw new Error('No default account provider configured');
		}
		const { additionalScopes, keepMinimalSignIn, ...sessionOptions } = options ?? {};
		const defaultAccountScopes = this.defaultAccountConfig.authenticationProvider.scopes[0];
		let scopes = additionalScopes ? distinct([...defaultAccountScopes, ...additionalScopes]) : defaultAccountScopes;
		if (keepMinimalSignIn) {
			const minimalScopes = await this.getMinimalSignInScopes(authProvider.id, additionalScopes ?? []);
			if (minimalScopes) {
				this.logService.info('[DefaultAccount] Requesting the scopes of the existing sign-in instead of the default scopes because it was signed in without them');
				// Unlike the additional scopes alone, these keep the new session usable as the default account's, whichever account signs in.
				scopes = distinct([...minimalScopes, ...(additionalScopes ?? [])]);
			}
		}
		const session = await this.authenticationService.createSession(authProvider.id, scopes, sessionOptions);
		for (const preferredExtension of this.defaultAccountConfig.preferredExtensions) {
			this.authenticationExtensionsService.updateAccountPreference(preferredExtension, authProvider.id, session.account);
		}
		await this.updateDefaultAccount();
		return this.defaultAccount;
	}

	/**
	 * The scopes to keep from an existing sign-in the default account can use, when the provider has no session that grants
	 * the default scopes, as after signing in through Settings Sync: those of the credential that already grants the
	 * requested scopes, so that renewing it does not narrow it, and otherwise the accepted scopes of the sign-in.
	 */
	private async getMinimalSignInScopes(authProviderId: string, requestedScopes: readonly string[]): Promise<readonly string[] | undefined> {
		const allScopes = this.defaultAccountConfig.authenticationProvider.scopes;
		const [defaultScopes, ...minimalScopeSets] = allScopes;
		try {
			const sessions = await this.findMatchingProviderSession(authProviderId, allScopes);
			if (!sessions || sessions.some(session => this.scopesMatch(session.scopes, defaultScopes))) {
				return undefined;
			}
			// The first session decides the account, as it does for the default account, so that nothing only another account granted is kept.
			const accountSessions = sessions.filter(session => session.account.id === sessions[0].account.id);
			// Only without another credential is a Connector-authorized one renewed, and then without its Connector scope, which only an explicit Connector action requests.
			const withoutConnectorScope = accountSessions.map(session => ({ scopes: session.scopes.filter(scope => scope !== copilotConnectorsScope) }));
			return copilotCredentialBaselineScopes(accountSessions, requestedScopes)
				?? copilotCredentialBaselineScopes(withoutConnectorScope, requestedScopes)
				?? minimalScopeSets.find(minimalScopes => accountSessions.some(session => this.scopesMatch(session.scopes, minimalScopes)));
		} catch (error) {
			this.logService.warn('[DefaultAccount] Unable to check the scopes of the existing sign-in; requesting the default scopes', getErrorMessage(error));
			return undefined;
		}
	}

	async signOut(): Promise<void> {
		const account = this.defaultAccount;
		if (!account) {
			return;
		}
		const linked = asGitHubAccount(account);
		const accounts = linked && linked.authenticationProvider.id !== account.authenticationProvider.id ? [linked, account] : [account];
		for (const { authenticationProvider: { id: providerId }, accountName } of accounts) {
			const sessions = (await this.authenticationService.getSessions(providerId)).filter(session => session.account.label === accountName);
			await Promise.all(sessions.map(session => this.authenticationService.removeSession(providerId, session.id)));
			this.authenticationUsageService.removeAccountUsage(providerId, accountName);
			this.authenticationAccessService.removeAllowedExtensions(providerId, accountName);
		}
	}

	async rememberMicrosoftAccount(account: { readonly id: string; readonly label: string }, service: CopilotServiceKind): Promise<void> {
		if (!this.isMicrosoftDefaultAccountEnabled()) {
			return;
		}
		this.storeRememberedMicrosoftAccount(account.label, service);
		await this.updateDefaultAccount();
	}

	async forgetMicrosoftAccount(): Promise<void> {
		this.removeRememberedMicrosoftAccount();
		await this.updateDefaultAccount();
	}

	// The remembered Microsoft account is stored, read, removed and watched by the four members below only.
	// They are the only place that names its storage key and scope, so that moving it elsewhere changes just these.

	private storeRememberedMicrosoftAccount(label: string, service: CopilotServiceKind): void {
		this.storageService.store(MICROSOFT_ACCOUNT_KEY, { label, service }, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private removeRememberedMicrosoftAccount(): void {
		this.storageService.remove(MICROSOFT_ACCOUNT_KEY, StorageScope.APPLICATION);
	}

	/** Reads the stored account. A value that is not a stored object is the label of an account remembered without a service. */
	private get rememberedMicrosoftAccount(): { readonly label: string; readonly service?: CopilotServiceKind } | undefined {
		const stored = this.storageService.get(MICROSOFT_ACCOUNT_KEY, StorageScope.APPLICATION);
		if (!stored) {
			return undefined;
		}
		try {
			const parsed: unknown = JSON.parse(stored);
			if (isObject(parsed)) {
				const { label, service } = parsed as { readonly label?: unknown; readonly service?: unknown };
				if (typeof label === 'string') {
					return { label, service: service === 'github' || service === 'm365' ? service : undefined };
				}
			}
		} catch {
			// Not JSON: an older build stored the label alone.
		}
		return { label: stored };
	}

	/** Fires when the remembered account changed. */
	private get onDidChangeRememberedMicrosoftAccount(): Event<unknown> {
		return this.storageService.onDidChangeValue(StorageScope.APPLICATION, MICROSOFT_ACCOUNT_KEY, this._store);
	}

	private isMicrosoftDefaultAccountEnabled(): boolean {
		return this.configurationService.getValue(AgentHostCopilotM365EnabledSettingId) === true;
	}

	/** Whether a Microsoft default account or a remembered Microsoft account exists, so that Microsoft provider changes can affect the default account. */
	private hasMicrosoftDefaultAccountState(): boolean {
		return this.defaultAccount?.authenticationProvider.id === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID
			|| !!this.rememberedMicrosoftAccount?.label;
	}

	/** Whether the registration or unregistration of the given authentication provider affects the default account. */
	private isFollowedProviderRegistration(providerId: string): boolean {
		return providerId === this.getDefaultAccountAuthenticationProvider().id
			|| (providerId === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID && this.isMicrosoftDefaultAccountEnabled() && this.hasMicrosoftDefaultAccountState());
	}

	/**
	 * Returns the Microsoft default account for the remembered account label, or `undefined` when there is none.
	 * Throws when the sessions of the Microsoft provider cannot be read.
	 */
	private async getMicrosoftDefaultAccount(): Promise<IDefaultAccountData | undefined> {
		const remembered = this.rememberedMicrosoftAccount;
		if (!remembered?.label) {
			return undefined;
		}
		const sessions = await this.authenticationService.getSessions(MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID, undefined, {}, true);
		const session = sessions.find(s => s.account.label === remembered.label);
		if (!session) {
			return undefined;
		}
		return {
			accountId: session.account.id,
			defaultAccount: {
				authenticationProvider: {
					id: MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID,
					name: this.authenticationService.getProvider(MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID).label,
					enterprise: false
				},
				accountName: session.account.label,
				sessionId: session.id,
				enterprise: false,
				...(remembered.service ? { copilotService: remembered.service } : {})
			},
			policyData: null,
			copilotTokenInfo: null
		};
	}

	/**
	 * Handles changes of the Microsoft provider's sessions. The remembered account is forgotten only when the
	 * session of the current Microsoft default account was removed and no session of that account remains.
	 */
	private async onDidChangeMicrosoftSessions(event: AuthenticationSessionsChangeEvent): Promise<void> {
		const current = this.defaultAccount;
		const currentIsMicrosoft = current?.authenticationProvider.id === MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID;
		if (!this.hasMicrosoftDefaultAccountState()) {
			return;
		}
		const currentSessionRemoved = currentIsMicrosoft && (event.removed?.some(session => session.id === current.sessionId) ?? false);
		if (currentSessionRemoved) {
			try {
				const sessions = await this.authenticationService.getSessions(MICROSOFT_DEFAULT_ACCOUNT_PROVIDER_ID, undefined, {}, true);
				if (this.rememberedMicrosoftAccount?.label === current.accountName && !sessions.some(session => session.account.label === current.accountName)) {
					this.logService.info('[DefaultAccount] The remembered Microsoft account signed out, forgetting it');
					await this.forgetMicrosoftAccount();
					return;
				}
			} catch (error) {
				this.logService.error('[DefaultAccount] Error while reading Microsoft sessions', getErrorMessage(error));
			}
		}
		await this.updateDefaultAccount();
	}

}

class DefaultAccountProviderContribution extends Disposable implements IWorkbenchContribution {

	static ID = 'workbench.contributions.defaultAccountProvider';

	constructor(
		@IProductService productService: IProductService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IDefaultAccountService defaultAccountService: IDefaultAccountService,
	) {
		super();
		const defaultAccountProvider = this._register(instantiationService.createInstance(DefaultAccountProvider, toDefaultAccountConfig(productService.defaultChatAgent)));
		defaultAccountService.setDefaultAccountProvider(defaultAccountProvider);
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: DEFAULT_ACCOUNT_SIGN_IN_COMMAND,
			title: localize2('signIn', 'Sign In'),
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const defaultAccountService = accessor.get(IDefaultAccountService);
		await defaultAccountService.signIn();
	}
});

registerWorkbenchContribution2(DefaultAccountProviderContribution.ID, DefaultAccountProviderContribution, WorkbenchPhase.BlockStartup);
