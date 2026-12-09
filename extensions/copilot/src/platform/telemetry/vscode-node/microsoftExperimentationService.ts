/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { getExperimentationServiceFromConfig, IExperimentationFilterProvider, IExperimentationService, TargetPopulation } from 'vscode-tas-client';
import { platform, PlatformToString } from '../../../util/vs/base/common/platform';
import { isObject } from '../../../util/vs/base/common/types';
import { CancellationError } from '../../../util/vs/base/common/errors';
import { mapsStrictEqualIgnoreOrder } from '../../../util/vs/base/common/map';
import { runOnChange } from '../../../util/vs/base/common/observable';
import { ICopilotTokenStore } from '../../authentication/common/copilotTokenStore';
import { AuthProviderId, ConfigKey, IConfigurationService } from '../../configuration/common/configurationService';
import { INTEGRATION_ID } from '../../endpoint/common/licenseAgreement';
import { IEnvService } from '../../env/common/envService';
import { packageJson } from '../../env/common/packagejson';
import { IVSCodeExtensionContext } from '../../extContext/common/extensionContext';
import { ILogService } from '../../log/common/logService';
import { IFetcherService } from '../../networking/common/fetcherService';
import { FetcherService } from '../../networking/vscode-node/fetcherServiceImpl';
import { ExperimentExposureLogger } from '../common/experimentExposure';
import { IExperimentationTelemetry, ITelemetryService } from '../common/telemetry';
import { BaseExperimentationService, RevocationGate, UserInfoStore } from '../node/baseExperimentationService';
import { createSignedOutAssignmentsFetch, createTasFetch, SIGNED_OUT_ASSIGNMENTS_ENDPOINTS } from './tasFetch';

function getTargetPopulation(isPreRelease: boolean): TargetPopulation {
	if (isPreRelease) {
		return TargetPopulation.Insiders;
	}

	return TargetPopulation.Public;
}

function trimVersionSuffix(version: string): string {
	return version.split('-')[0];
}

/**
 * Formats an ISO date into the `yyyymmddHH` form the experimentation backend expects
 * (10 digits: yyyymmddHH). Returns an empty string when unavailable.
 */
function formatReleaseDate(iso: string): string {
	if (!iso) {
		return '';
	}
	const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2})/.exec(iso);
	if (!match) {
		return '';
	}
	return match.slice(1, 5).join('');
}

/**
 * Reads and formats the product release date from `product.json`, or `undefined` on failure.
 */
function readReleaseDate(logService: ILogService, tag: string): string | undefined {
	try {
		const product = require(path.join(vscode.env.appRoot, 'product.json'));
		return formatReleaseDate(product.date ?? '');
	} catch (error) {
		logService.warn(`${tag} Failed to read product.json for release date: ${error}`);
		return undefined;
	}
}

const CopilotRelatedPluginVersionPrefix = 'X-Copilot-RelatedPluginVersion-';

export enum RelatedExtensionsFilter {
	CopilotRelatedPluginVersionCppTools = CopilotRelatedPluginVersionPrefix + 'msvscodecpptools',
	CopilotRelatedPluginVersionCMakeTools = CopilotRelatedPluginVersionPrefix + 'msvscodecmaketools',
	CopilotRelatedPluginVersionMakefileTools = CopilotRelatedPluginVersionPrefix + 'msvscodemakefiletools',
	CopilotRelatedPluginVersionCSharpDevKit = CopilotRelatedPluginVersionPrefix + 'msdotnettoolscsdevkit',
	CopilotRelatedPluginVersionPython = CopilotRelatedPluginVersionPrefix + 'mspythonpython',
	CopilotRelatedPluginVersionPylance = CopilotRelatedPluginVersionPrefix + 'mspythonvscodepylance',
	CopilotRelatedPluginVersionJavaPack = CopilotRelatedPluginVersionPrefix + 'vscjavavscodejavapack',
	CopilotRelatedPluginVersionTypescript = CopilotRelatedPluginVersionPrefix + 'vscodetypescriptlanguagefeatures',
	CopilotRelatedPluginVersionTypescriptNext = CopilotRelatedPluginVersionPrefix + 'msvscodevscodetypescriptnext',
	CopilotRelatedPluginVersionCSharp = CopilotRelatedPluginVersionPrefix + 'msdotnettoolscsharp',
	// Copilot related plugins
	CopilotRelatedPluginVersionCopilot = CopilotRelatedPluginVersionPrefix + 'githubcopilot',
	CopilotRelatedPluginVersionCopilotChat = CopilotRelatedPluginVersionPrefix + 'githubcopilotchat',
}

class RelatedExtensionsFilterProvider implements IExperimentationFilterProvider {
	constructor(private _logService: ILogService) { }

	private _getRelatedExtensions(): { name: string; version: string }[] {
		return [
			'ms-vscode.cpptools',
			'ms-vscode.cmake-tools',
			'ms-vscode.makefile-tools',
			'ms-dotnettools.csdevkit',
			'ms-python.python',
			'ms-python.vscode-pylance',
			'vscjava.vscode-java-pack',
			'vscode.typescript-language-features',
			'ms-vscode.vscode-typescript-next',
			'ms-dotnettools.csharp',
		]
			.map(name => {
				const extpj = vscode.extensions.getExtension(name)?.packageJSON as unknown;
				if (extpj && typeof extpj === 'object' && 'version' in extpj && typeof extpj.version === 'string') {
					return { name, version: extpj.version };
				}
			})
			.filter(plugin => plugin !== undefined);
	}

	getFilters(): Map<string, string> {
		this._logService.trace(`[RelatedExtensionsFilterProvider]::getFilters looking up related extensions`);
		const filters = new Map<string, string>();

		for (const extension of this._getRelatedExtensions()) {
			const filterName = CopilotRelatedPluginVersionPrefix + extension.name.replace(/[^A-Za-z]/g, '').toLowerCase();
			if (!Object.values<string>(RelatedExtensionsFilter).includes(filterName)) {
				this._logService.warn(`[RelatedExtensionsFilterProvider]::getFilters A filter could not be registered for the unrecognized related plugin "${extension.name}".`);
				continue;
			}
			filters.set(filterName, trimVersionSuffix(extension.version));
		}

		this._logService.trace(`[RelatedExtensionsFilterProvider]::getFilters Filters: ${JSON.stringify(Array.from(filters.entries()))}`);

		return filters;
	}
}

class CopilotExtensionsFilterProvider implements IExperimentationFilterProvider {
	constructor(private _logService: ILogService) { }

	getFilters(): Map<string, string> {
		const copilotExtensionversion = vscode.extensions.getExtension('github.copilot')?.packageJSON.version;
		const copilotChatExtensionVersion = packageJson.version;
		const completionsCoreVersion = packageJson.completionsCoreVersion;

		this._logService.trace(`[CopilotExtensionsFilterProvider]::getFilters Copilot Extension Version: ${copilotExtensionversion}, Copilot Chat Extension Version: ${copilotChatExtensionVersion}, Completions Core Version: ${completionsCoreVersion}`);
		const filters = new Map<string, string>();
		filters.set(RelatedExtensionsFilter.CopilotRelatedPluginVersionCopilot, copilotExtensionversion);
		filters.set(RelatedExtensionsFilter.CopilotRelatedPluginVersionCopilotChat, copilotChatExtensionVersion);
		filters.set('X-VSCode-CompletionsInChatExtensionVersion', completionsCoreVersion);
		return filters;
	}
}

class CopilotCompletionsFilterProvider implements IExperimentationFilterProvider {
	constructor(private _getCompletionsFilters: () => Map<string, string>, private _logService: ILogService) { }

	getFilters(): Map<string, string> {
		const filters = new Map<string, string>();
		for (const [key, value] of this._getCompletionsFilters()) {
			if (value !== '') {
				filters.set(key, value);
			}
		}
		this._logService.trace(`[CopilotCompletionsFilterProvider]::getFilters Filters: ${JSON.stringify(Array.from(filters.entries()))}`);
		return filters;
	}
}

export class GitHubAccountFilterProvider implements IExperimentationFilterProvider {
	constructor(private _userInfoStore: UserInfoStore, private _logService: ILogService) { }

	getFilters(): Map<string, string | undefined> {
		const orgListString = this._userInfoStore.organizationList?.join(',');
		this._logService.trace(`[GitHubAccountFilterProvider]::getFilters SKU: ${this._userInfoStore.sku}, Internal Org: ${this._userInfoStore.internalOrg}, IsFcv1: ${this._userInfoStore.isFcv1}, IsSn: ${this._userInfoStore.isSn}, IsVscodeTeamMember: ${this._userInfoStore.isVscodeTeamMember}, IsProxima: ${this._userInfoStore.isProxima}, OrganizationList: ${orgListString}`);
		const filters = new Map<string, string | undefined>();
		filters.set('X-GitHub-Copilot-SKU', this._userInfoStore.sku);
		filters.set('X-Microsoft-Internal-Org', this._userInfoStore.internalOrg);
		filters.set('X-GitHub-Copilot-IsFcv1', this._userInfoStore.isFcv1 ? '1' : '0');
		filters.set('X-GitHub-Copilot-IsSn', this._userInfoStore.isSn ? '1' : '0');
		filters.set('X-GitHub-Copilot-IsVscodeTeamMember', this._userInfoStore.isVscodeTeamMember ? '1' : '0');
		filters.set('X-GitHub-Copilot-IsProxima', this._userInfoStore.isProxima ? '1' : '0');
		filters.set('X-GitHub-Copilot-OrganizationList', orgListString);
		return filters;
	}

}

class DevDeviceIdFilterProvider implements IExperimentationFilterProvider {
	constructor(private _devDeviceId: string) { }

	getFilters(): Map<string, string> {
		const filters = new Map<string, string>();
		filters.set('X-VSCode-DevDeviceId', this._devDeviceId);
		return filters;
	}
}

class PlatformAndReleaseDateFilterProvider implements IExperimentationFilterProvider {
	private readonly _releaseDate: string | undefined;

	constructor(
		private _logService: ILogService
	) {
		this._releaseDate = readReleaseDate(_logService, '[PlatformAndReleaseDateFilterProvider]::readReleaseDate');
	}

	getFilters(): Map<string, string> {
		const filters = new Map<string, string>();

		const platformString = PlatformToString(platform);
		filters.set('X-VSCode-Platform', platformString);

		if (this._releaseDate) {
			filters.set('X-VSCode-ReleaseDate', this._releaseDate);
		}

		this._logService.trace(`[PlatformAndReleaseDateFilterProvider]::getFilters Filters: ${JSON.stringify(Array.from(filters.entries()))}`);
		return filters;
	}
}

class WindowKindFilterProvider implements IExperimentationFilterProvider {
	constructor(
		private _logService: ILogService
	) { }

	getFilters(): Map<string, string> {
		const filters = new Map<string, string>();

		// Mirrors the core `X-VSCode-WindowKind` filter (`editor` or `agents`).
		const windowKind = vscode.workspace.isAgentManaged ? 'agents' : 'editor';
		filters.set('X-VSCode-WindowKind', windowKind);

		this._logService.trace(`[WindowKindFilterProvider]::getFilters Filters: ${JSON.stringify(Array.from(filters.entries()))}`);
		return filters;
	}
}

/**
 * Emits integrator, Copilot account, Chat extension version, and environment userParams for the new TAS assignments API.
 * Reads the token fresh on each call; generic app/build/extension-identity/target filters come from `vscode-tas-client`.
 */
export class CopilotAssignmentsFilterProvider implements IExperimentationFilterProvider {
	private readonly _releaseDate: string | undefined;

	constructor(
		private readonly _copilotTokenStore: ICopilotTokenStore,
		private readonly _logService: ILogService
	) {
		this._releaseDate = readReleaseDate(_logService, '[CopilotAssignmentsFilterProvider]::readReleaseDate');
	}

	getFilters(): Map<string, string | undefined> {
		const token = this._copilotTokenStore.authenticationState === 'signedIn' ? this._copilotTokenStore.copilotToken : undefined;
		const internalOrg = token
			? (token.isVscodeTeamMember ? 'vscode' : token.isGitHubInternal ? 'github' : token.isMicrosoftInternal ? 'microsoft' : undefined)
			: undefined;

		const filters = new Map<string, string | undefined>();
		filters.set('integratorid', INTEGRATION_ID);
		filters.set('vscode_core_platform', PlatformToString(platform));
		if (this._releaseDate) {
			filters.set('vscode_core_releasedate', this._releaseDate);
		}
		filters.set('vscode_core_windowkind', vscode.workspace.isAgentManaged ? 'agents' : 'editor');
		filters.set('devdeviceid', vscode.env.devDeviceId);
		filters.set('copilottrackingid', token?.getTokenValue('tid'));
		filters.set('github_core_organizationid', token?.organizationList.join(','));
		filters.set('github_core_businessid', token?.enterpriseList.join(','));
		filters.set('github_core_copilotbillableentityid', token?.billableOwnerUniversalKey);
		filters.set('github_core_isghormsftstaff', internalOrg ? '1' : '0');
		filters.set('github_core_ghmsftorexternal', internalOrg ?? 'external');
		filters.set('github_core_userkind', token?.userKind || undefined);
		filters.set('github_core_copilotsku', token?.sku);
		filters.set('github_core_issn', token?.isSn() ? '1' : '0');
		filters.set('github_core_isfcv1', token?.isFcv1() ? '1' : '0');
		filters.set('github_core_isproxima', token?.isProxima() ? '1' : '0');
		filters.set('vscode_core_copilotchatextensionversion', trimVersionSuffix(packageJson.version));

		this._logService.trace(`[CopilotAssignmentsFilterProvider]::getFilters Filters: ${JSON.stringify(Array.from(filters.entries()))}`);
		return filters;
	}
}

export class MicrosoftExperimentationService extends BaseExperimentationService {
	// Token updates replace the delegate atomically, rather than refreshing the old endpoint with a new identity.
	protected override readonly refreshOnUserInfoChange = false;

	constructor(
		@ITelemetryService telemetryService: ITelemetryService,
		@IVSCodeExtensionContext context: IVSCodeExtensionContext,
		@IEnvService envService: IEnvService,
		@ICopilotTokenStore copilotTokenStore: ICopilotTokenStore,
		@IConfigurationService configurationService: IConfigurationService,
		@IFetcherService fetcherService: IFetcherService,
		@ILogService logService: ILogService
	) {

		const id = context.extension.id;
		const version = context.extension.packageJSON['version'];
		const targetPopulation = getTargetPopulation(envService.isPreRelease());
		const assignmentsFilterProvider = new CopilotAssignmentsFilterProvider(copilotTokenStore, logService);
		const signedOutFetch = createSignedOutAssignmentsFetch(fetcherService, logService);
		const getAssignments = () => {
			const token = copilotTokenStore.copilotToken;
			const state = copilotTokenStore.authenticationState;
			let exp = state === 'signedIn' ? token?.endpoints?.exp : undefined;
			const publicGitHub = configurationService.getConfig(ConfigKey.Shared.AuthProvider) !== AuthProviderId.GitHubEnterprise && !copilotTokenStore.githubEnterpriseUri;
			const plan = token?.rawCopilotPlan;
			const individual = token?.isIndividual && (plan === 'free' || plan === 'individual' || plan?.startsWith('individual_'));
			if (!exp && publicGitHub && state === 'signedIn' && individual) {
				exp = 'https://exp.individual.githubcopilot.com';
			}
			const signedOut = state === 'signedOut';
			const endpoint = signedOut ? SIGNED_OUT_ASSIGNMENTS_ENDPOINTS[0] : exp ? `${exp.replace(/\/+$/, '')}/api/v1/assignments` : undefined;
			return {
				endpoint,
				signedOut,
				filters: endpoint ? assignmentsFilterProvider.getFilters() : new Map<string, string | undefined>(),
			};
		};
		let assignments = getAssignments();
		let self: MicrosoftExperimentationService | undefined = undefined;
		let assignmentContext = '';
		let exposureLogger: ExperimentExposureLogger | undefined;
		const delegateFn = (memento: vscode.Memento, userInfoStore: UserInfoStore, gate: RevocationGate) => {
			const state = copilotTokenStore.authenticationState;
			const identity = state === 'signedOut' ? 'signedOut' : state === 'signedIn' ? copilotTokenStore.copilotToken?.getTokenValue('tid') : undefined;
			const wrappedMemento = new ExpMementoWrapper(memento, identity, envService);
			const snapshot = assignments;
			assignmentContext = '';
			// Route both the legacy (GET) and assignments (POST) requests through the extension's
			// fetcher service so they get proxy handling, retries/fallback, and the standard user-agent.
			const tasFetch = createTasFetch(fetcherService);
			const delegate = getExperimentationServiceFromConfig({
				extensionName: id,
				extensionVersion: version,
				targetPopulation,
				// Wrapped per generation so a superseded delegate's in-flight fetch cannot write
				// telemetry (e.g. overwrite `abexp.assignmentcontext`) after being replaced.
				telemetry: new RevocableExpTelemetry(telemetryService, gate, context => {
					assignmentContext = context;
					exposureLogger?.flushPending();
				}),
				memento: wrappedMemento,
				filterProviders: [
					new GitHubAccountFilterProvider(userInfoStore, logService),
					new RelatedExtensionsFilterProvider(logService),
					new CopilotExtensionsFilterProvider(logService),
					// The callback is called in super ctor. At that time, self/this is not initialized yet (but also, no filter could have been possibly set).
					new CopilotCompletionsFilterProvider(() => self?.getCompletionsFilters() ?? new Map(), logService),
					new DevDeviceIdFilterProvider(vscode.env.devDeviceId),
					new PlatformAndReleaseDateFilterProvider(logService),
					new WindowKindFilterProvider(logService),
				],
				fetch: (url, init) => {
					if (gate.isRevoked) {
						throw new CancellationError();
					}
					return tasFetch(url, init);
				},
				assignmentsEndpoint: snapshot.endpoint,
				assignmentsFetch: snapshot.signedOut ? (_url, init) => signedOutFetch(init, () => gate.isRevoked) : undefined,
				assignmentsFilterProviders: snapshot.endpoint ? [{ getFilters: () => snapshot.filters }] : undefined,
			});
			return new FirstFetchExperimentationService(delegate, () => wrappedMemento.missedCachedValue);
		};

		super(delegateFn, context, copilotTokenStore, configurationService, logService);

		self = this; // This is now fully initialized.

		// The telemetry senders refresh their cached tracking ID on `onDidStoreUpdate`; an account's exposures wait until they have.
		let senderTrackingId = copilotTokenStore.copilotToken?.getTokenValue('tid');
		const logger = exposureLogger = new ExperimentExposureLogger(telemetryService, logService, () => {
			const state = copilotTokenStore.authenticationState;
			if (state === 'signedOut') {
				return { signedIn: false };
			}
			const trackingId = state === 'signedIn' ? copilotTokenStore.copilotToken?.getTokenValue('tid') : undefined;
			return trackingId && trackingId === senderTrackingId ? { signedIn: true, trackingId } : undefined;
		}, () => assignmentContext);
		this.enableExposureEvents(logger);

		const legacyAccountFilterProvider = new GitHubAccountFilterProvider(this._userInfoStore, logService);
		let legacyAccountFilters = legacyAccountFilterProvider.getFilters();
		const updateAssignments = () => {
			const next = getAssignments();
			const nextLegacyAccountFilters = legacyAccountFilterProvider.getFilters();
			if (next.endpoint !== assignments.endpoint || next.signedOut !== assignments.signedOut || !mapsStrictEqualIgnoreOrder(next.filters, assignments.filters)
				|| !mapsStrictEqualIgnoreOrder(nextLegacyAccountFilters, legacyAccountFilters)) {
				assignments = next;
				legacyAccountFilters = nextLegacyAccountFilters;
				this.recreateDelegate();
			}
		};
		this._register(copilotTokenStore.onDidChangeTokenData(updateAssignments));
		this._register(copilotTokenStore.onDidChangeAuthenticationState(updateAssignments));
		this._register(copilotTokenStore.onDidChangeGitHubEnterpriseUri(updateAssignments));
		this._register(runOnChange(configurationService.getConfigObservable(ConfigKey.Shared.AuthProvider), updateAssignments));
		// After `updateAssignments` and the telemetry senders, so a replaced delegate's reads wait for its own assignment context.
		this._register(copilotTokenStore.onDidStoreUpdate(() => {
			senderTrackingId = copilotTokenStore.copilotToken?.getTokenValue('tid') ?? senderTrackingId;
			logger.flushPending();
		}));
		this._register(copilotTokenStore.onDidChangeAuthenticationState(() => logger.flushPending()));

		if (fetcherService instanceof FetcherService) {
			fetcherService.setExperimentationService(this);
		}
	}
}

/**
 * Wraps the telemetry service so a superseded delegate's writes are dropped once its generation
 * gate is revoked, preventing a stale in-flight fetch from overwriting shared telemetry
 * properties (notably `abexp.assignmentcontext`) after a newer delegate has replaced it.
 */
class RevocableExpTelemetry implements IExperimentationTelemetry {
	constructor(
		private readonly _actual: IExperimentationTelemetry,
		private readonly _gate: RevocationGate,
		private readonly _onAssignmentContext: (assignmentContext: string) => void,
	) { }

	setSharedProperty(name: string, value: string): void {
		if (this._gate.isRevoked) {
			return;
		}
		this._actual.setSharedProperty(name, value);
		if (name === 'abexp.assignmentcontext') {
			this._onAssignmentContext(value);
		}
	}

	postEvent(eventName: string, props: Map<string, string>): void {
		if (this._gate.isRevoked) {
			return;
		}
		this._actual.postEvent(eventName, props);
	}
}

/**
 * tas-client stops adopting fetched assignments once any has been read, so without cached
 * assignments, reads wait for the first fetch rather than keeping the empty assignments.
 */
class FirstFetchExperimentationService implements IExperimentationService {
	private _fetched = false;
	readonly initialFetch: Promise<void>;

	constructor(
		private readonly _actual: IExperimentationService,
		private readonly _missedCachedValue: () => boolean,
	) {
		this.initialFetch = _actual.initialFetch.then(() => { this._fetched = true; });
	}

	get initializePromise(): Promise<void> {
		return this._actual.initializePromise;
	}

	private get _readable(): boolean {
		return this._fetched || !this._missedCachedValue();
	}

	isFlightEnabled(flight: string): boolean {
		return this._readable && this._actual.isFlightEnabled(flight);
	}

	async isCachedFlightEnabled(flight: string): Promise<boolean> {
		await this._actual.initializePromise;
		return this._readable && this._actual.isCachedFlightEnabled(flight);
	}

	isFlightEnabledAsync(flight: string): Promise<boolean> {
		return this._actual.isFlightEnabledAsync(flight);
	}

	getTreatmentVariable<T extends boolean | number | string>(configId: string, name: string): T | undefined {
		return this._readable ? this._actual.getTreatmentVariable<T>(configId, name) : undefined;
	}

	getTreatmentVariableAsync<T extends boolean | number | string>(configId: string, name: string, checkCache?: boolean): Promise<T | undefined> {
		return this._actual.getTreatmentVariableAsync<T>(configId, name, checkCache);
	}

	dispose(): void {
		this._actual.dispose();
	}
}

class ExpMementoWrapper implements vscode.Memento {

	private _missedCachedValue = false;

	constructor(
		private readonly _actual: vscode.Memento,
		// The tracking ID or `signedOut`; undefined before sign-in settles. Once known, only assignments cached for it are loaded.
		private readonly _identity: string | undefined,
		@IEnvService private readonly _envService: IEnvService
	) {
	}

	get missedCachedValue(): boolean {
		return this._missedCachedValue;
	}

	keys(): readonly string[] {
		return this._actual.keys();
	}

	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	get<T>(key: string, defaultValue?: T): T | undefined {
		const value = this._getCachedValue<T>(key);
		this._missedCachedValue = value === undefined;
		return value ?? defaultValue;
	}

	private _getCachedValue<T>(key: string): T | undefined {
		const value = this._actual.get(key);
		if (!isWrappedExpValue(value)) {
			return undefined;
		}
		if (value.extensionVersion !== this._envService.getVersion()) {
			// The extension has been updated since this value was stored, so ignore it.
			return undefined;
		}
		if (this._identity && value.identity !== this._identity) {
			return undefined;
		}
		const age = (new Date()).getTime() - (new Date(value.savedDateTime)).getTime();
		const maxAge = 1000 * 60 * 60 * 24 * 3; // 3 days
		if (age > maxAge) {
			// The value is too old, so ignore it.
			return undefined;
		}
		return value.value as T;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	update(key: string, value: any): Thenable<void> {
		const wrapped: IWrappedExpValue = {
			$$$isWrappedExpValue: true,
			savedDateTime: (new Date()).toISOString(),
			extensionVersion: this._envService.getVersion(),
			identity: this._identity,
			value
		};
		return this._actual.update(key, wrapped);
	}
}

function isWrappedExpValue(obj: unknown): obj is IWrappedExpValue {
	return isObject(obj) && '$$$isWrappedExpValue' in obj;
}

interface IWrappedExpValue {
	$$$isWrappedExpValue: true;
	savedDateTime: string;
	extensionVersion: string;
	identity?: string;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	value: any;
}
