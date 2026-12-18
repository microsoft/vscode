/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { derived, IObservable, IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { AutomationTarget, IAutomationDescriptor, IAutomationRun } from '../../../chat/common/automations/automation.js';
import { AutomationCatalogueState, AutomationMutationGuard, AutomationUnavailableError, assertAutomationTargetAuthority, combineAutomationCatalogueStates, IAutomationCustomizationChoice, IAutomationProviderDescriptor, IAutomationRefreshOptions, IAutomationRunRequestResult, IAutomationService, ICreateAutomationOptions, IDeleteAutomationOptions, IGuardedAutomationUpdateResult, serializeAutomationEditableState, IUpdateAutomationOptions } from '../../../chat/common/automations/automationService.js';
import { isAgentHostEnvironmentAvailable, isAgentHostProvider } from '../../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionsProvider, ISessionsProviderAutomations } from '../../common/sessionsProvider.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { canSelectAutomationWorkspace } from './automationWorkspaceTrust.js';

/**
 * Provider-neutral catalogue and command router for Automations across registered Sessions providers.
 * Providers own persistence and execution; this service combines their observable state without a fallback store.
 */
export class ProviderAutomationService extends Disposable implements IAutomationService {

	declare readonly _serviceBrand: undefined;

	private readonly providersChanged;
	private readonly runsForCache = new Map<string, IObservable<readonly IAutomationRun[]>>();

	readonly automations: IObservable<readonly IAutomationDescriptor[]>;
	readonly runs: IObservable<readonly IAutomationRun[]>;
	readonly isRefreshing = derived(this, reader => {
		return this.getStores(reader).some(store => store.isRefreshing?.read(reader)
			|| store.catalogueState.read(reader) === 'loading');
	});
	readonly historyState = derived(this, reader => {
		return combineAutomationCatalogueStates(this.getStores(reader).map(store => store.historyState?.read(reader) ?? 'ready'));
	});
	/** Aggregate completeness, with errors taking precedence over loading, unavailability, and readiness. */
	readonly catalogueState: IObservable<AutomationCatalogueState>;
	readonly unavailableProviders: IObservable<readonly IAutomationProviderDescriptor[]>;
	/** Providers permitting creation; existing definitions may allow updates on providers absent from this list. */
	readonly availableProviders: IObservable<readonly IAutomationProviderDescriptor[]>;

	/** @param initialProvidersSettled Whether startup contributions have finished registering providers. */
	constructor(
		initialProvidersSettled: IObservable<boolean>,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
	) {
		super();
		this.providersChanged = observableSignalFromEvent(this, sessionsProvidersService.onDidChangeProviders);
		this.catalogueState = derived(this, reader => {
			const states = this.getStores(reader).map(store => store.catalogueState.read(reader));
			if (!initialProvidersSettled.read(reader)) {
				states.push('loading');
			}
			return states.length > 0 ? combineAutomationCatalogueStates(states) : 'unavailable';
		});
		this.unavailableProviders = derived(this, reader => {
			return this.getAvailableProviders(reader)
				.filter(provider => provider.automations?.enabled?.read(reader) !== false && provider.automations?.catalogueState.read(reader) === 'unavailable')
				.map(provider => {
					const reason = provider.automations?.unavailableReason?.read(reader);
					const reasonCode = provider.automations?.unavailableReasonCode?.read(reader);
					const message = provider.automations?.unavailableMessage;
					return {
						id: provider.id,
						label: provider.label,
						...(reason !== undefined ? { unavailableReason: reason } : {}),
						...(reasonCode !== undefined ? { unavailableReasonCode: reasonCode } : {}),
						...(message !== undefined ? { unavailableMessage: message } : {}),
					};
				});
		});
		this.availableProviders = derived(this, reader => {
			return this.getAvailableProviders(reader)
				.filter(provider => !isAgentHostProvider(provider) || provider.isVisibleInEnvironmentPicker?.read(reader) !== false)
				.filter(provider => provider.automations?.enabled?.read(reader) !== false && provider.automations?.canCreateAutomation.read(reader))
				.map(provider => ({
					id: provider.id,
					label: provider.label,
					...(provider.automations?.supportsOneTimeAutomation?.read(reader) ? { supportsOneTimeAutomation: true } : {}),
					...(provider.automations?.supportsExistingChatAutomation?.read(reader) ? { supportsExistingChatAutomation: true } : {}),
				}));
		});
		this.automations = derived(this, reader => {
			return this.getStores(reader).flatMap(store => [...store.automations.read(reader)])
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		});
		this.runs = derived(this, reader => {
			return this.getStores(reader).flatMap(store => [...store.runs.read(reader)])
				.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
		});
	}

	getAutomation(id: string): IAutomationDescriptor | undefined {
		return this.findAutomationStore(id)?.getAutomation(id);
	}

	async getCustomizationChoices(target: AutomationTarget, existingId: string | undefined, token: CancellationToken): Promise<readonly IAutomationCustomizationChoice[] | undefined> {
		const store = target.providerId ? this.sessionsProvidersService.getProvider(target.providerId)?.automations : undefined;
		return store?.getCustomizationChoices?.(target, existingId, token);
	}

	supportsContinueSession(providerId: string): boolean {
		return this.sessionsProvidersService.getProvider(providerId)?.automations?.supportsContinueSession?.(providerId) === true;
	}

	runsFor(automationId: string): IObservable<readonly IAutomationRun[]> {
		let result = this.runsForCache.get(automationId);
		if (!result) {
			result = derived(this, reader => this.runs.read(reader).filter(run => run.automationId === automationId));
			this.runsForCache.set(automationId, result);
		}
		return result;
	}

	canCreateAutomation(providerId: string | undefined): boolean {
		const store = providerId ? this.sessionsProvidersService.getProvider(providerId)?.automations : undefined;
		return store !== undefined && store.enabled?.get() !== false && store.canCreateAutomation.get();
	}

	async refresh(options?: IAutomationRefreshOptions): Promise<void> {
		await Promise.all(this.getStores().map(store => store.refresh?.(options)));
	}

	getProviderConfiguration(providerId: string | undefined) {
		const store = providerId ? this.sessionsProvidersService.getProvider(providerId)?.automations : undefined;
		return store?.enabled?.get() === false ? undefined : store?.configuration;
	}

	/** Routes creation only to the explicitly selected provider, rejecting unavailable destinations. */
	async createAutomation(options: ICreateAutomationOptions, mutationGuard?: AutomationMutationGuard): Promise<IAutomationDescriptor> {
		const providerId = options.target.providerId;
		const store = providerId ? this.sessionsProvidersService.getProvider(providerId)?.automations : undefined;
		if (!store || store.enabled?.get() === false || !store.canCreateAutomation.get()) {
			throw new AutomationUnavailableError(localize('automationCreateUnavailable', "Connect to an Agent Host that supports automations before creating one."));
		}
		if ((options.schedule.interval === 'once' || options.purpose !== undefined || options.request !== undefined || options.creationId !== undefined) && store.supportsOneTimeAutomation?.get() !== true) {
			throw new AutomationUnavailableError(localize('automationOneTimeUnavailable', "The selected provider does not support captured one-time requests."));
		}
		if (options.conversation && store.supportsExistingChatAutomation?.get() !== true) {
			throw new AutomationUnavailableError(localize('automationExistingChatUnavailable', "The selected provider does not support scheduling follow-ups in an existing chat."));
		}
		await this.requireTrustedWorkspace(options);
		return store.createAutomation(options, mutationGuard);
	}

	async updateAutomation(id: string, patch: IUpdateAutomationOptions): Promise<IAutomationDescriptor> {
		const expected = this.requireAutomationStore(id).getAutomation(id)!;
		const result = await this.updateAutomationIfUnchanged(id, patch, expected);
		if (result.kind === 'conflict') {
			throw new AutomationUnavailableError(localize('automationUpdateChanged', "The automation changed before the update could be applied."));
		}
		return result.automation;
	}

	/** Checks editable-state conflicts before cross-host restrictions so stale callers can refresh their definition. */
	async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor, mutationGuard?: AutomationMutationGuard): Promise<IGuardedAutomationUpdateResult> {
		const store = this.requireAutomationStore(id);
		const current = store.getAutomation(id);
		if (!current || serializeAutomationEditableState(current) !== serializeAutomationEditableState(expected)) {
			return { kind: 'conflict', current };
		}
		assertAutomationTargetAuthority(current, patch.target);
		if (patch.target || (patch.enabled ?? current.enabled)) {
			await this.requireTrustedWorkspace({ conversation: current.conversation, target: patch.target ?? current.target });
		}
		return store.updateAutomationIfUnchanged(id, patch, expected, mutationGuard);
	}

	private async requireTrustedWorkspace({ target, conversation }: Pick<IAutomationDescriptor, 'target' | 'conversation'>): Promise<void> {
		if (target.kind === 'workspace' && !conversation
			&& !await canSelectAutomationWorkspace(target.folderUri, target.providerId, this.sessionsManagementService, this.workspaceTrustRequestService, { requireProviderMatch: true })) {
			throw new AutomationUnavailableError(localize('automationWorkspaceNotTrusted', "Select an available, trusted workspace for this automation."));
		}
	}

	supportsDeleteHistoryChoice(id: string): boolean {
		return this.findAutomationStore(id)?.supportsDeleteHistoryChoice?.(id) === true;
	}

	getAutomationHistoryName(id: string): string | undefined {
		for (const provider of this.sessionsProvidersService.getProviders()) {
			const store = provider.automations;
			const name = store && store.enabled?.get() !== false ? store.getAutomationHistoryName?.(id) : undefined;
			if (name !== undefined) {
				return name;
			}
		}
		return undefined;
	}

	getAutomationHistoryState(id: string) {
		return this.findAutomationStore(id, true)?.getAutomationHistoryState?.(id);
	}

	async deleteAutomationHistory(id: string): Promise<void> {
		const store = this.requireAutomationStore(id, true);
		if (!store.deleteAutomationHistory || store.canDeleteAutomationHistory?.(id) !== true) {
			throw new AutomationUnavailableError(localize('automations.deleteRetainedHistoryUnavailable', "This automation's retained run history cannot currently be deleted."));
		}
		await store.deleteAutomationHistory(id);
		this.runsForCache.delete(id);
	}

	canDeleteAutomationHistory(id: string): boolean {
		return this.findAutomationStore(id, true)?.canDeleteAutomationHistory?.(id) === true;
	}

	async deleteAutomation(id: string, mutationGuard?: AutomationMutationGuard, options?: IDeleteAutomationOptions): Promise<void> {
		const store = this.requireAutomationStore(id);
		if (options !== undefined && store.supportsDeleteHistoryChoice?.(id) !== true) {
			throw new AutomationUnavailableError(localize('automations.deleteHistoryUnsupported', "This automation's provider does not support choosing whether to delete run history."));
		}
		await store.deleteAutomation(id, mutationGuard, options);
		this.runsForCache.delete(id);
	}

	async runAutomation(automationId: string, token?: CancellationToken): Promise<IAutomationRunRequestResult> {
		const store = this.requireAutomationStore(automationId);
		const expected = store.getAutomation(automationId)!;
		if (token?.isCancellationRequested) {
			throw new CancellationError();
		}
		await this.requireTrustedWorkspace(expected);
		if (token?.isCancellationRequested) {
			throw new CancellationError();
		}
		const current = store.getAutomation(automationId);
		if (!current || serializeAutomationEditableState(current) !== serializeAutomationEditableState(expected)) {
			throw new AutomationUnavailableError(localize('automationRunChanged', "The automation changed before it could be run. Try again."));
		}
		return store.runAutomation(automationId, token);
	}

	getActiveRunFor(automationId: string): IAutomationRun | undefined {
		return this.findAutomationStore(automationId)?.getActiveRunFor(automationId);
	}

	canRunAutomation(automationId: string): boolean {
		return this.findAutomationStore(automationId)?.canRunAutomation(automationId) === true;
	}

	canUpdateAutomation(automationId: string): boolean {
		return this.findAutomationStore(automationId)?.canUpdateAutomation(automationId) === true;
	}

	canDeleteAutomation(automationId: string): boolean {
		return this.findAutomationStore(automationId)?.canDeleteAutomation(automationId) === true;
	}

	canStopRun(run: IAutomationRun): boolean {
		return this.findAutomationStore(run.automationId)?.canStopRun?.(run) === true;
	}

	async stopRun(run: IAutomationRun): Promise<void> {
		const store = this.requireAutomationStore(run.automationId);
		if (!store.stopRun || !store.canStopRun?.(run)) {
			throw new AutomationUnavailableError(localize('automationStopUnavailable', "This automation run cannot be stopped from VS Code."));
		}
		await store.stopRun(run);
	}

	/** Tracks provider registration as part of catalogue selection for reactive callers. */
	private getAvailableProviders(reader?: IReader): ISessionsProvider[] {
		this.providersChanged.read(reader);
		return this.sessionsProvidersService.getProviders().filter(provider => provider.supportsWorkspaceSelection !== false
			&& (!isAgentHostProvider(provider) || isAgentHostEnvironmentAvailable(provider, reader)));
	}

	private getStores(reader?: IReader): ISessionsProviderAutomations[] {
		return this.getAvailableProviders(reader).flatMap(provider => {
			const store = provider.automations;
			return store && store.enabled?.read(reader) !== false ? [store] : [];
		});
	}

	/** Resolves an already provider-scoped identifier; a missing owner is never replaced by another host. */
	private findAutomationStore(id: string, includeHistoryOwners = false): ISessionsProviderAutomations | undefined {
		return this.sessionsProvidersService.getProviders()
			.map(provider => provider.automations)
			.find(store => store && store.enabled?.get() !== false && (!!store.getAutomation(id) || includeHistoryOwners && store.getAutomationHistoryName?.(id) !== undefined));
	}

	private requireAutomationStore(id: string, includeHistoryOwners = false): ISessionsProviderAutomations {
		const store = this.findAutomationStore(id, includeHistoryOwners);
		if (!store) {
			throw new AutomationUnavailableError(localize('automationUnavailable', "Automation '{0}' is unavailable. Its Agent Host may be disconnected or the automation may have been deleted.", id));
		}
		return store;
	}

}
