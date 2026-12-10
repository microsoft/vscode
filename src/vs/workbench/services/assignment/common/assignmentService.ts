/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IInstantiationService, refineServiceDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IKeyValueStorage, IExperimentationTelemetry, IExperimentationFilterProvider, ExperimentationService as TASClient } from 'tas-client';
import { Memento } from '../../../common/memento.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { TelemetryTrustedValue } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryData } from '../../../../base/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ASSIGNMENT_REFETCH_INTERVAL, ASSIGNMENT_STORAGE_KEY, AssignmentFilterProvider, IAssignmentService, TargetPopulation, VSCodeCoreAssignmentsFilterProvider, WindowKind } from '../../../../platform/assignment/common/assignment.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions, ConfigurationScope } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { asJson, IRequestService } from '../../../../platform/request/common/request.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DeferredPromise, disposableTimeout, RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { CopilotAssignmentFilterProvider, GitHubCoreAssignmentsFilterProvider } from './assignmentFilters.js';
import { IDefaultAccountService } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { AssignmentContextFilter } from './assignmentContextFilter.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { experimentsEnabled } from '../../telemetry/common/workbenchTelemetryUtils.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { mapsStrictEqualIgnoreOrder } from '../../../../base/common/map.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IDefaultAccount } from '../../../../base/common/defaultAccount.js';
import { isObject } from '../../../../base/common/types.js';

export interface IAssignmentFilter {
	/**
	 * Stable identifier for this filter. Used to persist and reconcile the set of
	 * assignment-context ids this filter has excluded, independently of other filters.
	 */
	readonly id: string;
	exclude(assignment: string): boolean;
	onDidChange: Event<void>;
}

export const IWorkbenchAssignmentService = refineServiceDecorator<IAssignmentService, IWorkbenchAssignmentService>(IAssignmentService);

/**
 * Scope prefix that the new TAS assignments endpoint (`/api/v1/assignments`) prepends to the
 * feature variable keys it returns (e.g. `/vscode/config.chat...`). The legacy endpoint and
 * VS Code both query treatments by the bare name, so this prefix must be accounted for when a
 * bare lookup misses. This is an interim workaround until tas-client strips the scope itself.
 */
const ASSIGNMENTS_SCOPE_PREFIX = '/vscode/';
const SIGNED_OUT_ASSIGNMENTS_ENDPOINTS = [
	'https://exp.enterprise.githubcopilot.com/api/v1/assignments',
	'https://exp.business.githubcopilot.com/api/v1/assignments',
	'https://exp.individual.githubcopilot.com/api/v1/assignments',
];
const SIGNED_OUT_ASSIGNMENTS_TIMEOUT = 5_000;
const SIGNED_OUT_ASSIGNMENTS_STAGGER = 1_000;

/**
 * Resolves a treatment value preferring the `/vscode/`-scoped key emitted by the new TAS
 * assignments endpoint over the bare key used by the legacy endpoint, so the new endpoint wins
 * when both assign a treatment (matching the behavior once tas-client strips the scope itself).
 * Falls back to the bare key for treatments served only by the legacy endpoint.
 *
 * Exported for testing.
 */
export function resolveScopedTreatment<T extends string | number | boolean>(read: (name: string) => T | undefined, name: string): T | undefined {
	const scoped = read(`${ASSIGNMENTS_SCOPE_PREFIX}${name}`);
	return scoped !== undefined ? scoped : read(name);
}

/**
 * Builds the telemetry payload for a tas-client feature query. The queried-feature name is marked
 * trusted so the telemetry cleaner does not redact a `/vscode/`-scoped name as a `user-file-path`.
 *
 * Exported for testing.
 */
export function toExperimentTelemetryData(props: Map<string, string>): ITelemetryData {
	const data: ITelemetryData = {};
	for (const [key, value] of props.entries()) {
		data[key] = key === 'ABExp.queriedFeature' ? new TelemetryTrustedValue(value) : value;
	}
	return data;
}

export interface IWorkbenchAssignmentService extends IAssignmentService {
	addTelemetryAssignmentFilter(filter: IAssignmentFilter): void;
	/** Resolves the effective value without delaying developer overrides; assignment metadata always comes from TAS. */
	getTreatmentWithAssignment<T extends string | number | boolean>(name: string): Promise<ITreatmentWithAssignment<T>>;
	/**
	 * The latest fetched assignment: its filtered assignment context and its feature variables keyed by their `/<scope>/` name without the scope,
	 * read together so they always describe the same fetch. Reads are not logged as treatment queries.
	 * VS Code's own `/vscode/` treatments are stored without their scope and are read with {@link getTreatment}.
	 */
	getScopedAssignment(scope: string): Promise<IScopedAssignment>;
}

export interface IScopedAssignment {
	readonly assignmentContext: string;
	readonly treatments: Readonly<Record<string, string | number | boolean>>;
}

export interface ITreatmentWithAssignment<T extends string | number | boolean> {
	readonly value: T | undefined;
	/** May remain pending after a developer override resolves; rejects on failure or cancellation, never conflating these with absence. */
	readonly hasAssignment: Promise<boolean>;
}

export async function resolveTreatmentWithAssignment<T extends string | number | boolean>(override: T | undefined, readAssignment: () => Promise<T | undefined>): Promise<ITreatmentWithAssignment<T>> {
	if (override !== undefined) {
		return { value: override, hasAssignment: readAssignment().then(value => value !== undefined) };
	}
	const value = await readAssignment();
	return { value, hasAssignment: Promise.resolve(value !== undefined) };
}

/** The assignment context and config parameters of the feature data tas-client persists after each fetch. */
function readPersistedAssignment(featureData: unknown): { readonly assignmentContext: string; readonly parameters: Record<string, unknown>[] } {
	if (!isObject(featureData)) {
		return { assignmentContext: '', parameters: [] };
	}
	const { assignmentContext, configs } = featureData as { assignmentContext?: unknown; configs?: unknown };
	return {
		assignmentContext: typeof assignmentContext === 'string' ? assignmentContext : '',
		parameters: (Array.isArray(configs) ? configs : [])
			.map(config => isObject(config) ? (config as { Parameters?: unknown }).Parameters : undefined)
			.filter((parameters): parameters is Record<string, unknown> => isObject(parameters)),
	};
}

class MementoKeyValueStorage implements IKeyValueStorage {

	private readonly mementoObj: Record<string, unknown>;

	constructor(private readonly memento: Memento<Record<string, unknown>>) {
		this.mementoObj = memento.getMemento(StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	async getValue<T>(key: string, defaultValue?: T | undefined): Promise<T | undefined> {
		const value = await this.mementoObj[key] as T | undefined;

		return value || defaultValue;
	}

	setValue<T>(key: string, value: T): void {
		this.mementoObj[key] = value;
		this.memento.saveMemento();
	}
}

class WorkbenchAssignmentServiceTelemetry extends Disposable implements IExperimentationTelemetry {

	private readonly _onDidUpdateAssignmentContext = this._register(new Emitter<void>());
	readonly onDidUpdateAssignmentContext = this._onDidUpdateAssignmentContext.event;

	private _previousAssignmentContext: string | undefined;
	private _lastAssignmentContext: string | undefined;
	private readonly lastLoggedTreatments = new Map<string, { value: string | undefined; assignmentContext: string | undefined }>();
	private lastLoggedAssignmentsValidation: { properties: Map<string, string>; assignmentContext: string | undefined } | undefined;
	get assignmentContext(): string[] | undefined {
		return this._lastAssignmentContext?.split(';');
	}

	constructor(
		private readonly telemetryService: ITelemetryService,
		private readonly productService: IProductService,
		private readonly contextFilter: AssignmentContextFilter
	) {
		super();

		// Re-apply the filters whenever a filter is added or changes its exclusion decisions.
		this._register(this.contextFilter.onDidChange(() => {
			if (this._previousAssignmentContext) {
				this._setAssignmentContext(this._previousAssignmentContext);
			}
		}));
	}

	private _setAssignmentContext(value: string): void {
		const filteredValue = this.contextFilter.filter(value);
		this._lastAssignmentContext = filteredValue;
		this._onDidUpdateAssignmentContext.fire();

		if (this.productService.tasConfig?.assignmentContextTelemetryPropertyName) {
			this.telemetryService.setExperimentProperty(this.productService.tasConfig.assignmentContextTelemetryPropertyName, filteredValue);
		}
	}

	// __GDPR__COMMON__ "abexp.assignmentcontext" : { "classification": "SystemMetaData", "purpose": "FeatureInsight" }
	setSharedProperty(name: string, value: string): void {
		if (name === this.productService.tasConfig?.assignmentContextTelemetryPropertyName) {
			this._previousAssignmentContext = value;
			return this._setAssignmentContext(value);
		}

		this.telemetryService.setExperimentProperty(name, value);
	}

	logTreatment(name: string, result: string | number | boolean | undefined): void {
		const treatmentValue = JSON.stringify(result);
		const previous = this.lastLoggedTreatments.get(name);
		if (previous && previous.value === treatmentValue && previous.assignmentContext === this._lastAssignmentContext) {
			return;
		}
		this.lastLoggedTreatments.set(name, { value: treatmentValue, assignmentContext: this._lastAssignmentContext });

		type TASClientReadTreatmentData = {
			treatmentName: string;
			treatmentValue: string | undefined;
		};

		type TASClientReadTreatmentClassification = {
			owner: 'sbatten';
			comment: 'Logged on the first treatment read per window and when its value or telemetry assignment context changes';
			treatmentValue: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The value of the read treatment' };
			treatmentName: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The name of the treatment that was read' };
		};

		this.telemetryService.publicLog2<TASClientReadTreatmentData, TASClientReadTreatmentClassification>('tasClientReadTreatmentComplete', {
			treatmentName: name,
			treatmentValue
		});
	}

	postEvent(eventName: string, props: Map<string, string>): void {
		if (eventName === 'assignments-validation') {
			const previous = this.lastLoggedAssignmentsValidation;
			if (previous && previous.assignmentContext === this._lastAssignmentContext && mapsStrictEqualIgnoreOrder(previous.properties, props)) {
				return;
			}
			this.lastLoggedAssignmentsValidation = { properties: new Map(props), assignmentContext: this._lastAssignmentContext };
		}

		const data = toExperimentTelemetryData(props);

		/* __GDPR__
			"query-expfeature" : {
				"owner": "sbatten",
				"comment": "Logs queries to the experiment service by feature for metric calculations",
				"ABExp.queriedFeature": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The experimental feature being queried" }
			}
		*/
		/* __GDPR__
			"assignments-validation" : {
				"owner": "sbatten",
				"comment": "Validation data for the new TAS assignments endpoint, compared against the legacy endpoint. Logged on the first response per window and when the payload or telemetry assignment context changes.",
				"FeatureVariableCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of feature variables returned by the new assignments endpoint" },
				"AssignedVariantCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of assigned variants returned by the new assignments endpoint" },
				"DataVersion": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Data version returned by the new assignments endpoint" },
				"AssignmentContext": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Assignment context returned by the new assignments endpoint" }
			}
		*/
		/* __GDPR__
			"call-assignments-error" : {
				"owner": "sbatten",
				"comment": "Logs errors when calling the new TAS assignments endpoint",
				"ErrorType": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The type of error encountered when calling the new assignments endpoint" }
			}
		*/
		/* __GDPR__
			"tas-call" : {
				"owner": "sbatten",
				"comment": "Logs each TAS call (legacy and new assignments endpoint) with its outcome, to confirm calls are made and succeeding per extension",
				"callType": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Which endpoint was called: legacy or assignments" },
				"outcome": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Call outcome: Success, ServerError, NoResponse, or GenericError" },
				"extensionName": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "The extension/host the TAS call was made for" },
				"assignmentContext": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The assignment context returned by this call's endpoint" }
			}
		*/
		this.telemetryService.publicLog(eventName, data);
	}
}

export class WorkbenchAssignmentService extends Disposable implements IAssignmentService {

	declare readonly _serviceBrand: undefined;

	private tasClient: Promise<TASClient> | undefined;
	private readonly tasSetupDisposables = this._register(new DisposableStore());
	private readonly refetchScheduler = this._register(new RunOnceScheduler(() => this.refetchAssignments(), ASSIGNMENT_REFETCH_INTERVAL));
	private refetchPromise: Promise<void> | undefined;
	private refetchAfterFilterChange = false;

	private assignmentsEndpoint: string | undefined;
	private signedOutAssignmentsEndpoint: string | undefined;
	private assignmentsAccount: IDefaultAccount | null | undefined;
	private accountInitialized = false;

	private networkInitialized = false;
	private setupGeneration = 0;
	/** Revokes the current setup's storage/telemetry/fetch wrappers, neutralizing a superseded in-flight client. */
	private revokeCurrentSetup: (() => void) | undefined;
	private readonly overrideInitDelay: Promise<void>;

	private readonly contextFilter: AssignmentContextFilter;
	private readonly telemetry: WorkbenchAssignmentServiceTelemetry;
	private readonly keyValueStorage: IKeyValueStorage;

	private readonly experimentsEnabled: boolean;

	private readonly _onDidRefetchAssignments = this._register(new Emitter<void>());
	public readonly onDidRefetchAssignments = this._onDidRefetchAssignments.event;

	constructor(
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IProductService private readonly productService: IProductService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IRequestService private readonly requestService: IRequestService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this.experimentsEnabled = experimentsEnabled(configurationService, productService, this.environmentService);

		if (this.experimentsEnabled) {
			this.tasClient = this.setupTASClient();

			this._register(this.defaultAccountService.onDidChangeDefaultAccount(() => this.recreateTasClientIfAccountChanged()));
			this.defaultAccountService.getDefaultAccount().then(() => {
				if (!this._store.isDisposed) {
					this.accountInitialized = true;
					const client = this.tasClient;
					this.recreateTasClientIfAccountChanged();
					if (client === this.tasClient && this.defaultAccountService.currentDefaultAccount && !this.assignmentsEndpoint) {
						this.logMissingAssignmentsEndpoint();
					}
				}
			}, error => {
				if (!this._store.isDisposed) {
					this.logService.error('WorkbenchAssignmentService: Failed to initialize account routing', error);
				}
			});

			// Revoke the final client's wrappers before disposing it.
			this._register(toDisposable(() => {
				this.revokeCurrentSetup?.();
				WorkbenchAssignmentService.disposeTasClient(this.tasClient);
			}));
		}

		this.contextFilter = this._register(new AssignmentContextFilter(storageService));
		this.telemetry = this._register(new WorkbenchAssignmentServiceTelemetry(telemetryService, productService, this.contextFilter));
		this._register(this.telemetry.onDidUpdateAssignmentContext(() => this._onDidRefetchAssignments.fire()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('experiments.override')) {
				this._onDidRefetchAssignments.fire();
			}
		}));

		this.keyValueStorage = new MementoKeyValueStorage(new Memento<Record<string, unknown>>('experiment.service.memento', storageService));

		// For development purposes, configure the delay until tas local tas treatment ovverrides are available
		const overrideDelaySetting = configurationService.getValue('experiments.overrideDelay');
		const overrideDelay = typeof overrideDelaySetting === 'number' ? overrideDelaySetting : 0;
		this.overrideInitDelay = timeout(overrideDelay);
	}

	async getTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
		const result = await this.doGetTreatment<T>(name);
		this.telemetry.logTreatment(name, result);
		return result;
	}

	async getTreatmentWithAssignment<T extends string | number | boolean>(name: string): Promise<ITreatmentWithAssignment<T>> {
		await this.overrideInitDelay;
		const override = this.configurationService.getValue<T>(`experiments.override.${name}`);
		const result = await resolveTreatmentWithAssignment(override, () => this.getAssignedTreatment<T>(name, true));
		this.telemetry.logTreatment(name, result.value);
		return result;
	}

	private async doGetTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
		await this.overrideInitDelay; // For development purposes, allow overriding tas assignments to test variants locally.

		const override = this.configurationService.getValue<T>(`experiments.override.${name}`);
		if (override !== undefined) {
			return override;
		}

		return this.getAssignedTreatment<T>(name, false);
	}

	private async getAssignedTreatment<T extends string | number | boolean>(name: string, requireCurrentClient: boolean): Promise<T | undefined> {
		if (!this.tasClient) {
			return undefined;
		}

		if (!this.experimentsEnabled) {
			return undefined;
		}

		for (let attempt = 0; attempt < 2; attempt++) {
			if (requireCurrentClient && this._store.isDisposed) {
				throw new CancellationError();
			}
			const clientPromise: Promise<TASClient> = this.tasClient;
			const client = await clientPromise;

			// Prefer cached treatments while the initial fetch is still pending.
			if (!this.networkInitialized) {
				await client.getTreatmentVariableAsync<T>('vscode', `${ASSIGNMENTS_SCOPE_PREFIX}${name}`, true);
			}
			// Assignment metadata must not outlive its client; legacy value-only reads retain their original contract.
			if (requireCurrentClient) {
				if (this._store.isDisposed) {
					throw new CancellationError();
				}
				if (clientPromise !== this.tasClient) {
					continue;
				}
			}
			return resolveScopedTreatment<T>(readName => client.getTreatmentVariable<T>('vscode', readName), name);
		}
		throw new CancellationError();
	}

	/** Signed-out requests discover a reachable endpoint; signed-in routing remains account-specific. */
	private getAssignmentsEndpoint(): string | undefined {
		const account = this.defaultAccountService.currentDefaultAccount;
		// A known account can be routed before initialization completes; null is ambiguous until then.
		if (!this.accountInitialized && !account) {
			return undefined;
		}
		if (!account) {
			return SIGNED_OUT_ASSIGNMENTS_ENDPOINTS[0];
		}
		let exp = account?.entitlementsData?.endpoints?.exp;
		if (!exp) {
			const plan = account?.entitlementsData?.copilot_plan;
			const isIndividual = plan === 'free' || plan === 'individual' || plan?.startsWith('individual_');
			if (this.defaultAccountService.getDefaultAccountAuthenticationProvider().enterprise || account?.enterprise || (account && !isIndividual)) {
				return undefined;
			}
			exp = 'https://exp.individual.githubcopilot.com';
		}
		return `${exp.replace(/\/+$/, '')}/api/v1/assignments`;
	}

	private logMissingAssignmentsEndpoint(): void {
		this.logService.warn('WorkbenchAssignmentService: Waiting for an account-provided TAS endpoint from account updates.');
	}

	/** Account changes invalidate new-endpoint assignments even when the endpoint stays the same. */
	private recreateTasClientIfAccountChanged(): void {
		if (this._store.isDisposed || !this.accountInitialized) {
			return;
		}
		const next = this.getAssignmentsEndpoint();
		const account = this.defaultAccountService.currentDefaultAccount;
		// Without a new endpoint no account identity is sent, so only an endpoint change matters.
		const accountChanged = (next !== undefined || this.assignmentsEndpoint !== undefined)
			&& (account?.sessionId !== this.assignmentsAccount?.sessionId || account?.authenticationProvider.id !== this.assignmentsAccount?.authenticationProvider.id);
		if (next !== this.assignmentsEndpoint || accountChanged) {
			this.tasClient = this.setupTASClient();
		}
	}

	private readonly assignmentsFetch = async (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }, token = CancellationToken.None): Promise<{ status: number; json(): Promise<unknown> }> => {
		const context = await this.requestService.request({
			type: init.method,
			url,
			data: init.body,
			headers: init.headers,
			disableCache: true,
			callSite: 'assignmentService.assignments',
		}, token);
		return {
			status: context.res.statusCode ?? 0,
			json: async () => (await asJson(context)) ?? {},
		};
	};

	private async fetchSignedOutAssignments(init: Parameters<typeof this.assignmentsFetch>[1], isRevoked: () => boolean): Promise<{ status: number; json(): Promise<unknown> }> {
		const preferred = this.signedOutAssignmentsEndpoint;
		const endpoints = preferred
			? [preferred, ...SIGNED_OUT_ASSIGNMENTS_ENDPOINTS.filter(endpoint => endpoint !== preferred)]
			: SIGNED_OUT_ASSIGNMENTS_ENDPOINTS;
		// A remembered host only fails over on errors; time-based hedging is limited to discovery.
		const hedge = !preferred;
		const disposables = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		disposables.add(toDisposable(() => cancellation.dispose(true)));
		const result = new DeferredPromise<{ status: number; json(): Promise<unknown> }>();
		let next = 0;
		let pending = 0;
		const launchNext = async () => {
			if (result.isSettled) {
				return;
			}
			if (isRevoked()) {
				result.error(new CancellationError());
				return;
			}
			const endpoint = endpoints[next++];
			pending++;
			if (hedge && next < endpoints.length) {
				scheduler.schedule();
			}
			try {
				const response = await this.assignmentsFetch(endpoint, init, cancellation.token);
				if (response.status < 200 || response.status >= 300) {
					throw new Error(`TAS returned HTTP ${response.status}`);
				}
				const data = await response.json();
				const fields = isObject(data) ? data as Record<string, unknown> : undefined;
				if (!fields || !isObject(fields.featureVariables) || typeof fields.assignmentContext !== 'string'
					|| !Object.values(fields.featureVariables).every(value => typeof value === 'string')) {
					throw new Error('Invalid TAS assignments response');
				}
				if (result.isSettled) {
					return;
				}
				if (isRevoked()) {
					throw new CancellationError();
				}
				this.signedOutAssignmentsEndpoint = endpoint;
				result.complete({ status: response.status, json: async () => data });
			} catch (error) {
				if (result.isSettled) {
					return;
				}
				if (isRevoked()) {
					result.error(new CancellationError());
					return;
				}
				this.logService.warn(`WorkbenchAssignmentService: Signed-out TAS request failed at ${endpoint}`, error);
				pending--;
				if (next < endpoints.length) {
					scheduler.cancel();
					void launchNext();
				} else if (pending === 0) {
					result.error(new Error('All signed-out TAS endpoints failed'));
				}
			}
		};
		const scheduler = disposables.add(new RunOnceScheduler(() => { void launchNext(); }, SIGNED_OUT_ASSIGNMENTS_STAGGER));
		disposableTimeout(() => {
			this.logService.warn('WorkbenchAssignmentService: Signed-out TAS discovery timed out');
			// An unresponsive remembered host never fails over, so rediscover with hedging next time.
			if (preferred && this.signedOutAssignmentsEndpoint === preferred) {
				this.signedOutAssignmentsEndpoint = undefined;
			}
			result.error(new Error('Signed-out TAS discovery timed out'));
		}, SIGNED_OUT_ASSIGNMENTS_TIMEOUT, disposables);
		try {
			void launchNext();
			return await result.p;
		} finally {
			disposables.dispose();
		}
	}

	private async setupTASClient(): Promise<TASClient> {
		this.tasSetupDisposables.clear();
		this.refetchScheduler.cancel();
		this.refetchPromise = undefined;
		this.refetchAfterFilterChange = false;

		// Each setup supersedes the previous client; track a generation so a stale client's
		// initialFetch cannot flip networkInitialized for a newer client.
		const generation = ++this.setupGeneration;
		this.networkInitialized = false;

		// Revoke the previous setup's wrappers, then dispose its client. Revoking neutralizes a
		// superseded, still-in-flight client: after replacement it can no longer write the shared
		// memento, emit telemetry, or hit the assignments endpoint. This is needed because the
		// tas-client's dispose() only stops its polling timer, not an already-running fetch.
		this.revokeCurrentSetup?.();
		WorkbenchAssignmentService.disposeTasClient(this.tasClient);

		let revoked = false;
		this.revokeCurrentSetup = () => { revoked = true; };

		// Reference the shared memento/telemetry/fetch lazily (at call time): they are assigned in
		// the constructor body after the initial setupTASClient() call has already started.
		const service = this;

		const keyValueStorage: IKeyValueStorage = {
			getValue<T>(key: string, defaultValue?: T): Promise<T | undefined> {
				return service.keyValueStorage.getValue<T>(key, defaultValue);
			},
			setValue<T>(key: string, value: T): void {
				if (!revoked) {
					service.keyValueStorage.setValue<T>(key, value);
				}
			},
		};

		const telemetry: IExperimentationTelemetry = {
			setSharedProperty(name: string, value: string): void {
				if (!revoked) {
					service.telemetry.setSharedProperty(name, value);
				}
			},
			postEvent(eventName: string, props: Map<string, string>): void {
				if (!revoked) {
					service.telemetry.postEvent(eventName, props);
				}
			},
		};

		const targetPopulation = this.productService.quality === 'stable' ?
			TargetPopulation.Public : (this.productService.quality === 'exploration' ?
				TargetPopulation.Exploration : TargetPopulation.Insiders);

		const filterProvider = new AssignmentFilterProvider(
			this.productService.version,
			this.productService.nameLong,
			this.telemetryService.machineId,
			this.telemetryService.devDeviceId,
			targetPopulation,
			this.productService.date ?? '',
			this.environmentService.isSessionsWindow ? WindowKind.Agents : WindowKind.Editor
		);

		const extensionsFilterProvider = this.instantiationService.createInstance(CopilotAssignmentFilterProvider);
		this.tasSetupDisposables.add(extensionsFilterProvider);
		this.tasSetupDisposables.add(extensionsFilterProvider.onDidChangeFilters(() => this.refetchAssignments(true)));

		// Both endpoints remain active; the assignments API uses its own userParam names.
		const assignmentsEndpoint = this.getAssignmentsEndpoint();
		const signedOut = !this.defaultAccountService.currentDefaultAccount;
		this.assignmentsEndpoint = assignmentsEndpoint;
		this.assignmentsAccount = this.defaultAccountService.currentDefaultAccount;
		if (this.assignmentsAccount && !assignmentsEndpoint) {
			this.logMissingAssignmentsEndpoint();
		}
		const coreAssignmentsFilterProvider = new VSCodeCoreAssignmentsFilterProvider(
			this.productService.version,
			this.productService.nameLong,
			this.telemetryService.devDeviceId,
			targetPopulation,
			this.productService.date ?? '',
			this.environmentService.isSessionsWindow ? WindowKind.Agents : WindowKind.Editor
		);
		const githubAssignmentsFilterProvider = this.tasSetupDisposables.add(this.instantiationService.createInstance(GitHubCoreAssignmentsFilterProvider));
		this.tasSetupDisposables.add(githubAssignmentsFilterProvider.onDidChangeFilters(() => this.refetchAssignments(true)));
		const assignmentsFilterProviders: IExperimentationFilterProvider[] = [
			coreAssignmentsFilterProvider,
			githubAssignmentsFilterProvider,
			{ getFilters: () => extensionsFilterProvider.getAssignmentsFilters() },
		];

		const tasConfig = this.productService.tasConfig!;

		// tas-client ships as pure ESM; load it via a runtime-resolved URL so bundlers do not
		// rewrite the import (mirrors how the editor loads the `@vscode/diff` module).
		const tasClientUrl = resolveAmdNodeModulePath('tas-client', 'dist/tas-client.min.js');
		const tasClientModule = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${tasClientUrl}`) as typeof import('tas-client');

		// Measure the client-side latency of the first network call to the
		// Treatment Assignment Service. The fetch is triggered by constructing
		// the client, so start timing right before construction to exclude
		// module loading time from the measurement.
		const fetchStopWatch = StopWatch.create();
		const tasClient = new tasClientModule.ExperimentationService({
			filterProviders: [filterProvider, extensionsFilterProvider],
			telemetry,
			storageKey: ASSIGNMENT_STORAGE_KEY,
			keyValueStorage,
			assignmentContextTelemetryPropertyName: tasConfig.assignmentContextTelemetryPropertyName,
			telemetryEventName: tasConfig.telemetryEventName,
			endpoint: tasConfig.endpoint,
			extensionName: 'vscode-core',
			assignmentsEndpoint,
			assignmentsFilterProviders: assignmentsEndpoint ? assignmentsFilterProviders : undefined,
			assignmentsFetch: (url, init) => {
				if (revoked) {
					throw new CancellationError();
				}
				return signedOut ? service.fetchSignedOutAssignments(init, () => revoked) : service.assignmentsFetch(url, init);
			},
			// TAS polling only updates persistent storage after treatments have been consumed.
			refetchInterval: 0,
		});

		await tasClient.initializePromise;
		tasClient.initialFetch.then(() => {
			if (this._store.isDisposed || generation !== this.setupGeneration) {
				return; // superseded by a newer setup
			}
			this.networkInitialized = true;
			this.logFetchLatency('initial', fetchStopWatch.elapsed());
			if (!this.refetchPromise) {
				this.refetchScheduler.schedule();
			}
		}).catch(() => undefined);

		return tasClient;
	}

	private logFetchLatency(fetchType: 'initial' | 'refetch', durationMs: number): void {
		type TASClientFetchLatencyData = {
			fetchType: string;
			durationMs: number;
		};

		type TASClientFetchLatencyClassification = {
			owner: 'sbatten';
			comment: 'Measures the client-side latency of fetching treatment assignments from the experiment service (TAS)';
			fetchType: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether this was the initial fetch or a refetch' };
			durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time in milliseconds the fetch took to complete' };
		};

		this.telemetryService.publicLog2<TASClientFetchLatencyData, TASClientFetchLatencyClassification>('tasClientFetchLatency', {
			fetchType,
			durationMs
		});
	}

	private refetchAssignments(filtersChanged = false): Promise<void> {
		if (!this.tasClient || this._store.isDisposed) {
			return Promise.resolve();
		}

		if (this.refetchPromise) {
			this.refetchAfterFilterChange ||= filtersChanged;
		} else {
			this.refetchScheduler.cancel();
			this.refetchAfterFilterChange = false;
			this.refetchPromise = this.doRefetchAssignments(this.tasClient);
		}
		return this.refetchPromise;
	}

	private async doRefetchAssignments(client: Promise<TASClient>): Promise<void> {
		try {
			const tasClient = await client;
			await tasClient.initialFetch;
			if (this._store.isDisposed || client !== this.tasClient) {
				return;
			}

			const refetchStopWatch = StopWatch.create();
			await tasClient.getTreatmentVariableAsync('vscode', 'refresh', false);
			if (!this._store.isDisposed && client === this.tasClient) {
				this.logFetchLatency('refetch', refetchStopWatch.elapsed());
			}
		} catch (error) {
			this.logService.error('WorkbenchAssignmentService: Failed to refresh assignments', error);
		} finally {
			if (!this._store.isDisposed && client === this.tasClient) {
				this.refetchPromise = undefined;
				this.refetchScheduler.schedule(this.refetchAfterFilterChange ? 0 : ASSIGNMENT_REFETCH_INTERVAL);
			}
		}
	}

	async getCurrentExperiments(): Promise<string[] | undefined> {
		if (!this.tasClient) {
			return undefined;
		}

		if (!this.experimentsEnabled) {
			return undefined;
		}

		await this.tasClient;

		return this.telemetry.assignmentContext;
	}

	async getScopedAssignment(scope: string): Promise<IScopedAssignment> {
		const treatments: Record<string, string | number | boolean> = {};
		if (!this.tasClient || !this.experimentsEnabled) {
			return { assignmentContext: '', treatments };
		}

		await this.tasClient;

		// Once a treatment is read, tas-client keeps serving its live assignment but persists each new fetch,
		// so the context and the values both come from the persisted fetch rather than mixing the two.
		const persisted = readPersistedAssignment(await this.keyValueStorage.getValue<unknown>(ASSIGNMENT_STORAGE_KEY));
		const prefix = `/${scope}/`;
		for (const parameters of persisted.parameters) {
			for (const [key, value] of Object.entries(parameters)) {
				if (key.startsWith(prefix) && key.length > prefix.length && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
					treatments[key.substring(prefix.length)] = value;
				}
			}
		}
		return { assignmentContext: persisted.assignmentContext && this.contextFilter.filter(persisted.assignmentContext), treatments };
	}

	addTelemetryAssignmentFilter(filter: IAssignmentFilter): void {
		this.contextFilter.addFilter(filter);
	}

	/** Disposes a TAS client once it resolves. Safe to call with `undefined`. */
	private static disposeTasClient(client: Promise<TASClient> | undefined): void {
		client?.then(c => c.dispose()).catch(() => undefined);
	}
}

registerSingleton(IWorkbenchAssignmentService, WorkbenchAssignmentService, InstantiationType.Delayed);

const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
registry.registerConfiguration({
	...workbenchConfigurationNodeBase,
	'properties': {
		'workbench.enableExperiments': {
			'type': 'boolean',
			'description': localize('workbench.enableExperiments', "Fetches experiments to run from a Microsoft online service."),
			'default': true,
			'scope': ConfigurationScope.APPLICATION,
			'restricted': true,
			'tags': ['usesOnlineServices']
		}
	}
});
