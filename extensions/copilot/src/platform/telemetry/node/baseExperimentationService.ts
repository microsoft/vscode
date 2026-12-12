/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import type { IExperimentationService as ITASExperimentationService } from 'vscode-tas-client';
import { equals } from '../../../util/vs/base/common/arrays';
import { IntervalTimer } from '../../../util/vs/base/common/async';
import { Emitter } from '../../../util/vs/base/common/event';
import { Disposable, MutableDisposable, toDisposable } from '../../../util/vs/base/common/lifecycle';
import { ICopilotTokenStore } from '../../authentication/common/copilotTokenStore';
import { IConfigurationService } from '../../configuration/common/configurationService';
import { IVSCodeExtensionContext } from '../../extContext/common/extensionContext';
import { ILogService } from '../../log/common/logService';
import { ExperimentExposureLogger, ExposureGate, IExposureScope } from '../common/experimentExposure';
import { IExposureReportingExperimentationService, TreatmentExposureReporter, TreatmentsChangeEvent } from '../common/nullExperimentationService';

/**
 * Scope prefix that the new TAS assignments endpoint (`/api/v1/assignments`) prepends to the
 * feature variable keys it returns (e.g. `/vscode/config.chat...`). The legacy endpoint and
 * callers query treatments by the bare name, so this prefix must be accounted for when a bare
 * lookup misses. This is an interim workaround until vscode-tas-client strips the scope itself.
 */
const ASSIGNMENTS_SCOPE_PREFIX = '/vscode/';

export class UserInfoStore extends Disposable {
	private _internalOrg: string | undefined;
	private _sku: string | undefined;
	private _isFcv1: boolean | undefined;
	private _isSn: boolean | undefined;
	private _isVscodeTeamMember: boolean | undefined;
	private _organizationList: string[] | undefined;
	private _isProxima = false;

	private _onDidChangeUserInfo = this._register(new Emitter<void>());
	readonly onDidChangeUserInfo = this._onDidChangeUserInfo.event;

	static INTERNAL_ORG_STORAGE_KEY = 'exp.github.copilot.internalOrg';
	static SKU_STORAGE_KEY = 'exp.github.copilot.sku';
	static IS_FCV1_STORAGE_KEY = 'exp.github.copilot.isFcv1';
	static IS_SN_STORAGE_KEY = 'exp.github.copilot.isSn';
	static IS_VSCODE_TEAM_MEMBER_STORAGE_KEY = 'exp.github.copilot.isVscodeTeamMember';
	static ORGANIZATION_LIST_STORAGE_KEY = 'exp.github.copilot.organizationList';
	static IS_PROXIMA_STORAGE_KEY = 'exp.github.copilot.isProxima';
	constructor(
		private readonly context: IVSCodeExtensionContext,
		copilotTokenStore: ICopilotTokenStore
	) {
		super();

		if (copilotTokenStore) {
			const getInternalOrg = (): string | undefined => {
				if (copilotTokenStore.copilotToken?.isVscodeTeamMember) {
					return 'vscode';
				} else if (copilotTokenStore.copilotToken?.isGitHubInternal) {
					return 'github';
				} else if (copilotTokenStore.copilotToken?.isMicrosoftInternal) {
					return 'microsoft';
				}
				return undefined;
			};

			this._register(copilotTokenStore.onDidChangeTokenData(() => {
				this.updateUserInfo(getInternalOrg(), copilotTokenStore.copilotToken?.sku, copilotTokenStore.copilotToken?.isFcv1(), copilotTokenStore.copilotToken?.isSn(), copilotTokenStore.copilotToken?.isVscodeTeamMember, copilotTokenStore.copilotToken?.organizationList, copilotTokenStore.copilotToken?.isProxima() ?? false);
			}));

			if (copilotTokenStore.copilotToken) {
				this.updateUserInfo(getInternalOrg(), copilotTokenStore.copilotToken.sku, copilotTokenStore.copilotToken.isFcv1(), copilotTokenStore.copilotToken.isSn(), copilotTokenStore.copilotToken.isVscodeTeamMember, copilotTokenStore.copilotToken.organizationList, copilotTokenStore.copilotToken.isProxima());
			} else {
				const cachedInternalValue = this.context.globalState.get<string>(UserInfoStore.INTERNAL_ORG_STORAGE_KEY);
				const cachedSkuValue = this.context.globalState.get<string>(UserInfoStore.SKU_STORAGE_KEY);
				const cachedIsFcv1Value = this.context.globalState.get<boolean>(UserInfoStore.IS_FCV1_STORAGE_KEY);
				const cachedIsSnValue = this.context.globalState.get<boolean>(UserInfoStore.IS_SN_STORAGE_KEY);
				const cachedIsVscodeTeamMemberValue = this.context.globalState.get<boolean>(UserInfoStore.IS_VSCODE_TEAM_MEMBER_STORAGE_KEY);
				const cachedOrganizationListValue = this.context.globalState.get<string[]>(UserInfoStore.ORGANIZATION_LIST_STORAGE_KEY);
				const cachedIsProximaValue = this.context.globalState.get<boolean>(UserInfoStore.IS_PROXIMA_STORAGE_KEY) ?? false;
				this.updateUserInfo(cachedInternalValue, cachedSkuValue, cachedIsFcv1Value, cachedIsSnValue, cachedIsVscodeTeamMemberValue, cachedOrganizationListValue, cachedIsProximaValue);
			}

		}
	}

	get internalOrg(): string | undefined {
		return this._internalOrg;
	}

	get sku(): string | undefined {
		return this._sku;
	}

	get isFcv1(): boolean | undefined {
		return this._isFcv1;
	}

	get isSn(): boolean | undefined {
		return this._isSn;
	}

	get isVscodeTeamMember(): boolean | undefined {
		return this._isVscodeTeamMember;
	}

	get isProxima(): boolean {
		return this._isProxima;
	}

	/**
	 * The list of organization IDs the user belongs to.
	 * This can be used in ExP to target specific organizations via the X-GitHub-Copilot-OrganizationList filter.
	 */
	get organizationList(): string[] | undefined {
		return this._organizationList;
	}

	private updateUserInfo(internalOrg: string | undefined, sku: string | undefined, isFcv1: boolean | undefined, isSn: boolean | undefined, isVscodeTeamMember: boolean | undefined, organizationList: string[] | undefined, isProxima: boolean): void {
		if (this._internalOrg === internalOrg && this._sku === sku && this._isFcv1 === isFcv1 && this._isSn === isSn && this._isVscodeTeamMember === isVscodeTeamMember && equals(this._organizationList, organizationList) && this._isProxima === isProxima) {
			// no change
			return;
		}

		this._internalOrg = internalOrg;
		this._sku = sku;
		this._isFcv1 = isFcv1;
		this._isSn = isSn;
		this._isVscodeTeamMember = isVscodeTeamMember;
		this._organizationList = organizationList;
		this._isProxima = isProxima;
		void this.context.globalState.update(UserInfoStore.INTERNAL_ORG_STORAGE_KEY, this._internalOrg);
		void this.context.globalState.update(UserInfoStore.SKU_STORAGE_KEY, this._sku);
		void this.context.globalState.update(UserInfoStore.IS_FCV1_STORAGE_KEY, this._isFcv1);
		void this.context.globalState.update(UserInfoStore.IS_SN_STORAGE_KEY, this._isSn);
		void this.context.globalState.update(UserInfoStore.IS_VSCODE_TEAM_MEMBER_STORAGE_KEY, this._isVscodeTeamMember);
		void this.context.globalState.update(UserInfoStore.ORGANIZATION_LIST_STORAGE_KEY, this._organizationList);
		void this.context.globalState.update(UserInfoStore.IS_PROXIMA_STORAGE_KEY, this._isProxima);

		this._onDidChangeUserInfo.fire();
	}

}

/**
 * A one-way switch used to neutralize a superseded delegate. `tas-client`'s `dispose()` only
 * stops polling; an already in-flight fetch can still complete and write shared state. Revoking
 * the gate makes that delegate's storage/telemetry writes no-ops so it cannot overwrite the
 * memento (`VSCode.ABExp.FeatureData`) or `abexp.assignmentcontext` after being replaced.
 */
export class RevocationGate {
	private _revoked = false;
	get isRevoked(): boolean {
		return this._revoked;
	}
	revoke(): void {
		this._revoked = true;
	}
}

/** Wraps a memento so writes are dropped once the gate is revoked (reads still pass through). */
class RevocableMemento implements vscode.Memento {
	constructor(
		private readonly _actual: vscode.Memento,
		private readonly _gate: RevocationGate,
	) { }

	keys(): readonly string[] {
		return this._actual.keys();
	}

	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	get<T>(key: string, defaultValue?: T): T | undefined {
		return defaultValue === undefined ? this._actual.get<T>(key) : this._actual.get<T>(key, defaultValue);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	update(key: string, value: any): Thenable<void> {
		if (this._gate.isRevoked) {
			return Promise.resolve();
		}
		return this._actual.update(key, value);
	}
}

export type TASClientDelegateFn = (memento: vscode.Memento, userInfoStore: UserInfoStore, gate: RevocationGate) => ITASExperimentationService;

export class BaseExperimentationService extends Disposable implements IExposureReportingExperimentationService {

	declare _serviceBrand: undefined;
	private readonly _refreshTimer = this._register(new IntervalTimer());
	private readonly _previouslyReadTreatments = new Map<string, boolean | string | number | undefined>();

	protected _delegate: ITASExperimentationService;
	protected readonly _userInfoStore: UserInfoStore;
	protected readonly refreshOnUserInfoChange: boolean = true;

	/** Disposes the current delegate (stopping its polling); auto-disposes the previous one on replacement. */
	private readonly _delegateDisposable = this._register(new MutableDisposable());

	private readonly _delegateFn: TASClientDelegateFn;
	private readonly _globalState: vscode.Memento;
	private _delegateGeneration = 0;
	private _delegateRead = false;
	private readonly _exposureLogger = this._register(new MutableDisposable<ExperimentExposureLogger>());

	protected _onDidTreatmentsChange = this._register(new Emitter<TreatmentsChangeEvent>());
	readonly onDidTreatmentsChange = this._onDidTreatmentsChange.event;

	constructor(
		delegateFn: TASClientDelegateFn,
		@IVSCodeExtensionContext context: IVSCodeExtensionContext,
		@ICopilotTokenStore copilotTokenStore: ICopilotTokenStore,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService
	) {
		super();

		this._userInfoStore = this._register(new UserInfoStore(context, copilotTokenStore));

		// Refresh treatments when user info changes
		this._register(this._userInfoStore.onDidChangeUserInfo(async () => {
			if (!this.refreshOnUserInfoChange) {
				return;
			}
			await this._delegate.getTreatmentVariableAsync('vscode', 'refresh');
			this._logService.trace(`[BaseExperimentationService] User info changed, refreshed treatments`);
			this._signalTreatmentsChangeEvent();
		}));

		// Refresh treatments every hour
		this._refreshTimer.cancelAndSet(async () => {
			await this._delegate.getTreatmentVariableAsync('vscode', 'refresh');
			this._logService.trace(`[BaseExperimentationService] Refreshed treatments on timer`);
			this._signalTreatmentsChangeEvent();
		}, 60 * 60 * 1000);

		this._delegateFn = delegateFn;
		this._globalState = context.globalState;
		this._delegate = this._createDelegate();
	}

	private _createDelegate(): ITASExperimentationService {
		const generation = ++this._delegateGeneration;
		this._delegateRead = false;
		const gate = new RevocationGate();
		const memento = new RevocableMemento(this._globalState, gate);
		const delegate = this._delegateFn(memento, this._userInfoStore, gate);
		// Revoke this generation's storage/telemetry writes and stop its polling when it is
		// superseded (a newer delegate is assigned) or the service is disposed, so a still
		// in-flight fetch cannot overwrite the shared memento / assignment context afterwards.
		this._delegateDisposable.value = toDisposable(() => {
			gate.revoke();
			delegate.dispose();
		});
		delegate.initialFetch.then(() => {
			if (generation !== this._delegateGeneration || this._store.isDisposed) {
				return; // superseded by a newer delegate, or the service was disposed
			}
			this._logService.trace(`[BaseExperimentationService] Initial fetch completed`);
			// A replacement delegate (e.g. once the assignments endpoint arrives) may carry
			// different assignments; announce any changes so experiment-based config updates.
			this._signalTreatmentsChangeEvent();
		});
		return delegate;
	}

	/**
	 * Creates a fresh delegate, disposing the previous one (stopping its polling). Used
	 * when inputs captured at delegate-creation time (e.g. the assignments endpoint) change.
	 */
	protected recreateDelegate(): void {
		this._delegate = this._createDelegate();
	}

	protected enableExposureEvents(logger: ExperimentExposureLogger): void {
		this._exposureLogger.value = logger;
	}

	private _signalTreatmentsChangeEvent = () => {
		const affectedTreatmentVariables: string[] = [];
		for (const [key, previousValue] of this._previouslyReadTreatments) {
			const currentValue = this._readTreatmentVariable(key);
			if (currentValue !== previousValue) {
				this._logService.trace(`[BaseExperimentationService] Treatment changed: ${key} from ${previousValue} to ${currentValue}`);
				this._previouslyReadTreatments.set(key, currentValue);
				affectedTreatmentVariables.push(key);
			}
		}

		if (affectedTreatmentVariables.length > 0) {
			this._onDidTreatmentsChange.fire({
				affectedTreatmentVariables
			});

			this._configurationService.updateExperimentBasedConfiguration(affectedTreatmentVariables);
		}
	};

	async hasTreatments(): Promise<void> {
		await this._delegate.initializePromise;
		return this._delegate.initialFetch;
	}

	getTreatmentVariable<T extends boolean | number | string>(name: string): T | undefined {
		const result = this.peekTreatmentVariable<T>(name);
		if (name !== ExposureGate) {
			this._reportExposure(this._getExposureScope(), name, result);
		}
		return result;
	}

	peekTreatmentVariable<T extends boolean | number | string>(name: string): T | undefined {
		const result = this._readTreatmentVariable<T>(name);
		this._previouslyReadTreatments.set(name, result);
		return result;
	}

	createExposureReporter(): TreatmentExposureReporter {
		const scope = this._getExposureScope();
		return (name, value) => this._reportExposure(scope, name, value);
	}

	/** Sends the reads kept until the tracking ID and assignment context were known. */
	protected flushExposures(): void {
		// Deferred so that the listeners that update the tracking ID and assignment context run first.
		queueMicrotask(() => {
			if (!this._store.isDisposed) {
				this._flushPendingExposures();
			}
		});
	}

	private _reportExposure(scope: IExposureScope | undefined, name: string, value: boolean | number | string | undefined): void {
		const logger = this._exposureLogger.value;
		if (logger) {
			logger.report(scope, name, value);
			// A snapshot taken before they were known can be reported after.
			this._flushPendingExposures();
		}
	}

	private _flushPendingExposures(): void {
		// Only once something else has read the delegate: reading it stops it from installing an unforced fetch.
		if (this._delegateRead) {
			this._exposureLogger.value?.flush(name => this._readTreatmentVariable(name));
		}
	}

	private _getExposureScope(): IExposureScope | undefined {
		const scope = this._exposureLogger.value?.createScope();
		// Without a tracking ID or assignment context the read is kept, and the gate checked, until both are known.
		if (scope?.trackingId && scope.assignmentContext && this._readTreatmentVariable(ExposureGate) !== true) {
			return undefined;
		}
		return scope;
	}

	/**
	 * Reads a treatment, preferring the `/vscode/`-scoped key over the bare key. Interim workaround
	 * till its fixed upstream: the new TAS assignments endpoint namespaces its returned feature
	 * variable keys with a `/vscode/` scope that vscode-tas-client does not strip. Reading the
	 * scoped key first makes the new endpoint win over the legacy (bare) key when both assign a
	 * treatment - matching the behavior once the scope is stripped upstream - while still resolving
	 * legacy-only treatments from the bare key.
	 */
	private _readTreatmentVariable<T extends boolean | number | string>(name: string): T | undefined {
		this._delegateRead = true;
		let result = this._delegate.getTreatmentVariable('vscode', `${ASSIGNMENTS_SCOPE_PREFIX}${name}`) as T | undefined;
		if (result === undefined) {
			result = this._delegate.getTreatmentVariable('vscode', name) as T | undefined;
		}
		return result;
	}

	// Note: This is only temporarily until we have fully migrated to the new completions implementation.
	// At that point, we can remove this method and the related code.
	private _completionsFilters: Map<string, string> = new Map<string, string>();
	async setCompletionsFilters(filters: Map<string, string>): Promise<void> {
		if (equalMap(this._completionsFilters, filters)) {
			return;
		}

		this._completionsFilters.clear();
		for (const [key, value] of filters) {
			this._completionsFilters.set(key, value);
		}

		await this._delegate.initialFetch;
		await this._delegate.getTreatmentVariableAsync('vscode', 'refresh');
		this._signalTreatmentsChangeEvent();
	}

	protected getCompletionsFilters(): Map<string, string> {
		return this._completionsFilters;
	}
}

function equalMap(map1: Map<string, string>, map2: Map<string, string>): boolean {
	if (map1.size !== map2.size) {
		return false;
	}

	for (const [key, value] of map1) {
		if (map2.get(key) !== value) {
			return false;
		}
	}

	return true;
}
