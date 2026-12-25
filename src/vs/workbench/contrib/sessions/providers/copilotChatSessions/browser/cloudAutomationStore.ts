/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { asGitHubAccount } from '../../../../../../base/common/defaultAccount.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { autorun, derived, IObservable, observableSignalFromEvent, observableValue, runOnChange, transaction } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { isStringArray } from '../../../../../../base/common/types.js';
import { equals } from '../../../../../../base/common/objects.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { createPricingMetaFromBilling, normalizeCAPIBilling, readAgentModelPricingMeta } from '../../../../../../platform/agentHost/common/meta/agentModelMeta.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { AutomationDetail, AutomationTrigger, CreateAutomationRequest, EditAutomationRequest } from '../../../../../../platform/github/common/missionControl/automations.js';
import { Model } from '../../../../../../platform/github/common/missionControl/models.js';
import { Task } from '../../../../../../platform/github/common/missionControl/tasks.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { getGitHubRepositoryId } from '../../../../../../platform/github/common/githubUrls.js';
import { RepositoryPicker } from '../../../../chat/browser/agentSessions/repositoryPicker.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import { AutomationTarget, IAutomationDescriptor, IAutomationRun, IAutomationSchedule, IAutomationSessionTemplate, isAutomationVisible } from '../../../../chat/common/automations/automation.js';
import { AutomationCatalogueState, AutomationMutationGuard, AutomationMutationUncertainError, AutomationToolCatalog, AutomationUnavailableError, assertAutomationSessionTemplateAuthority, IAutomationProviderConfiguration, IAutomationRefreshOptions, IAutomationRunRequestResult, ICreateAutomationOptions, IGuardedAutomationUpdateResult, IUpdateAutomationOptions, serializeAutomationEditableState } from '../../../../chat/common/automations/automationService.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING } from '../../../../chat/common/automations/automationsEnabled.js';
import { automationTriggerChoices, canEditAutomationTriggers, hasAutomationEventTrigger } from '../../../../chat/common/automations/automationTriggers.js';
import { observableShowSharedAutomationsByOthers } from '../../../../chat/common/automations/automationViewState.js';
import { AUTO_RAW_MODEL_ID, COPILOT_VENDOR_ID, ILanguageModelChatMetadataAndIdentifier } from '../../../../chat/common/languageModels.js';
import { resolveModelIdentifier } from '../../../../chat/common/modelSelection.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../../services/github/common/githubService.js';
import { AgentSessionProviders } from '../../../../chat/browser/agentSessions/agentSessions.js';
import { GITHUB_REMOTE_FILE_SCHEME } from '../../../../../services/sessions/common/session.js';
import { ISessionModelsSnapshot, ISessionsProviderAutomations } from '../../../common/sessionsProvider.js';
import { CloudAutomationToolCatalog, GitHubCloudAutomationStore, ICloudAutomationEntry, ICloudAutomationHistoryEntry } from './githubCloudAutomationStore.js';

interface ICloudAutomationCatalogueItem {
	readonly entry: ICloudAutomationEntry;
	readonly automation: IAutomationDescriptor;
}

/** Adapts the account-bound cloud store to the provider-neutral Automation contract. */
export class CloudAutomationStore extends Disposable implements ISessionsProviderAutomations {
	private readonly store = observableValue<GitHubCloudAutomationStore | undefined>(this, undefined);
	readonly taskAccess = derived(this, reader => this.store.read(reader)?.taskAccess.read(reader));
	private readonly modelsRequested = observableValue(this, false);
	private readonly modelCatalog = derived(this, reader => this.store.read(reader)?.modelCatalog.read(reader));
	get onDidChangeModels(): Event<void> {
		return Event.any(Event.fromObservableLight(this.modelCatalog), this.entitlementService.onDidChangeUsageBasedBilling);
	}
	private readonly refreshError = observableValue<string | undefined>(this, undefined);
	private readonly accountInitialized = observableValue(this, false);
	private readonly accountInitialization: Promise<void>;
	readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
	private readonly pendingRefreshes = observableValue(this, 0);
	readonly isRefreshing = derived(this, reader =>
		this.pendingRefreshes.read(reader) > 0);
	private historyRefresh: Promise<void> | undefined;
	private discoveryAttempts = 0;
	private readonly historyScheduler = this._register(new RunOnceScheduler(() => {
		this.discoveryAttempts = Math.max(0, this.discoveryAttempts - 1);
		this.refreshHistoryInBackground();
	}, 15_000));
	readonly enabled: IObservable<boolean>;
	readonly catalogueState = derived<AutomationCatalogueState>(this, reader =>
		this.refreshError.read(reader) ? 'error' : this.store.read(reader)?.catalogueState.read(reader)
			?? (this.enabled.read(reader) && !this.accountInitialized.read(reader) ? 'loading' : 'unavailable'));
	readonly unavailableReason = derived(this, reader => this.refreshError.read(reader)
		?? (this.enabled.read(reader) && this.accountInitialized.read(reader) && !this.store.read(reader)
			? localize('cloudAutomations.unavailable', "Sign in to GitHub.com and enable cloud automations before continuing.")
			: undefined));
	readonly unavailableMessage = localize('cloudAutomations.unavailableMessage', "GitHub Cloud automations are unavailable.");
	readonly canCreateAutomation = derived(this, reader =>
		this.enabled.read(reader) && this.catalogueState.read(reader) === 'ready' && this.store.read(reader)?.mutationUncertain.read(reader) === false);
	private readonly catalogue = derived(this, reader => {
		const automations: IAutomationDescriptor[] = [];
		const itemsById = new Map<string, ICloudAutomationCatalogueItem>();
		for (const entry of this.store.read(reader)?.entries.read(reader) ?? []) {
			const automation = this.toAutomation(entry);
			automations.push(automation);
			itemsById.set(automation.id, { entry, automation });
		}
		return { automations, itemsById };
	}).keepObserved(this._store);
	readonly automations = derived(this, reader => this.catalogue.read(reader).automations);
	private readonly showSharedByOthers: IObservable<boolean>;
	readonly runs = derived(this, reader => {
		const showSharedByOthers = this.showSharedByOthers.read(reader);
		return (this.store.read(reader)?.history.read(reader) ?? [])
			.filter(({ entry }) => isAutomationVisible(this.toAutomation(entry), showSharedByOthers))
			.map(entry => this.toRun(entry)).filter(run => run !== undefined);
	});
	readonly configuration: IAutomationProviderConfiguration;

	constructor(
		private readonly providerId: string,
		private readonly sessionTypeId: string,
		resolveRepositoryUri: (workspace: URI) => URI | undefined | Promise<URI | undefined>,
		@IConfigurationService configurationService: IConfigurationService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IChatEntitlementService private readonly entitlementService: IChatEntitlementService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
		@IGitHubService private readonly gitHubService: IGitHubService,
		@IWorkbenchGitHubService workbenchGitHubService: IWorkbenchGitHubService,
		@IStorageService storageService: IStorageService,
		@INotificationService notificationService: INotificationService,
	) {
		super();
		this.showSharedByOthers = observableShowSharedAutomationsByOthers(this, storageService, this._store);
		this.accountInitialization = (async () => {
			await defaultAccountService.getDefaultAccount();
			if (!this._store.isDisposed) {
				this.accountInitialized.set(true, undefined);
			}
		})();
		this.configuration = {
			sessionTypes: [sessionTypeId],
			description: localize('cloudAutomations.description', "Runs even when your computer is off, triggered by events or on a schedule."),
			timeZone: 'UTC',
			targetChangeDisabledReason: localize('cloudAutomations.targetImmutable', "Certain settings cannot be changed for an existing cloud automation. Duplicate this automation to change those settings."),
			tools: derived(this, reader => toToolCatalog(this.store.read(reader)?.toolCatalog.read(reader), !!this.store.read(reader))),
			loadTools: () => this.store.get()?.loadTools(),
			triggers: derived(this, reader => this.store.read(reader)?.triggerCatalog.read(reader) ?? { kind: 'loading' as const }),
			loadTriggers: () => this.store.get()?.loadTriggers(),
			pickWorkspace: token => this.pickWorkspace(token),
			getWorkspaceTarget: workspace => derived(reader => this.store.read(reader)?.getWorkspaceTarget(workspace).read(reader)
				?? { disabledReason: localize('cloudAutomations.targetUnavailable', "Cloud automations are unavailable.") }),
		};
		const configurationChanged = observableSignalFromEvent(this, configurationService.onDidChangeConfiguration);
		const sentimentChanged = observableSignalFromEvent(this, entitlementService.onDidChangeSentiment);
		const accountChanged = observableSignalFromEvent(this, defaultAccountService.onDidChangeDefaultAccount);
		const clientChanged = observableSignalFromEvent(this, workbenchGitHubService.onDidChangeDefaultClient);
		this.enabled = derived(this, reader => {
			configurationChanged.read(reader);
			sentimentChanged.read(reader);
			return configurationService.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) === true
				&& configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) === true
				&& configurationService.getValue<boolean>(ChatAIDisabledSettingId) !== true
				&& !entitlementService.sentiment.hidden;
		});
		this._register(autorun(reader => {
			accountChanged.read(reader);
			clientChanged.read(reader);
			this.historyScheduler.cancel();
			this.discoveryAttempts = 0;
			this.historyRefresh = undefined;
			const account = asGitHubAccount(defaultAccountService.currentDefaultAccount);
			if (!account) {
				this.accountInitialized.read(reader);
			}
			let store: GitHubCloudAutomationStore | undefined;
			const enabled = this.enabled.read(reader);
			this.logService.trace('[CloudAutomations] Store availability', {
				providerId: this.providerId,
				enabled,
				hasDefaultAccount: !!account,
				enterprise: account?.enterprise,
			});
			if (enabled && account && !account.enterprise) {
				store = reader.store.add(instantiationService.createInstance(GitHubCloudAutomationStore, resolveRepositoryUri));
			}
			transaction(tx => {
				this.store.set(store, tx);
				this.refreshError.set(undefined, tx);
				this.historyState.set('ready', tx);
			});
			if (store) {
				void (async () => {
					// Let synchronous account and client invalidations settle before starting requests.
					await Promise.resolve();
					this.assertCurrentStore(store);
					await this.refresh();
				})().catch(error => {
					if (!isCancellationError(error)) {
						this.logService.warn(`[CloudAutomations] Initial refresh failed (catalogueState=${this.catalogueState.read(undefined)}, historyState=${this.historyState.read(undefined)})`, error);
					}
				});
			}
		}));
		this._register(runOnChange(this.showSharedByOthers, () => {
			if (this.store.get()) {
				void this.refresh({ background: true }).catch(error => {
					if (!isCancellationError(error)) {
						this.logService.warn('[CloudAutomations] Visibility refresh failed', error);
					}
				});
			}
		}));
		this._register(autorun(reader => {
			const store = this.store.read(reader);
			if (this.modelsRequested.read(reader)) {
				store?.loadModels();
			}
		}));
		this._register(autorun(reader => {
			const store = this.store.read(reader);
			if (store && store.modelCatalog.read(reader)?.kind === 'error') {
				const notification = notificationService.prompt(Severity.Error, localize('cloudAutomations.modelsLoadFailed', "Could not load models for cloud automations."), [{
					label: localize('cloudAutomations.retryModels', "Retry"),
					run: () => {
						this.assertCurrentStore(store);
						store.loadModels(true);
					},
				}]);
				reader.store.add(toDisposable(() => notification.close()));
			}
		}));
	}

	getModelsSnapshot(desiredModelId?: string): ISessionModelsSnapshot {
		this.modelsRequested.set(true, undefined);
		this.store.get()?.loadModels();
		const catalog = this.modelCatalog.get();
		const models = catalog?.kind === 'ready'
			? catalog.catalog.data
				.filter(model => model.model_picker_enabled !== false && model.policy?.state !== 'disabled')
				.map(model => toAutomationModel(model, this.entitlementService.quotas.usageBasedBilling === true))
			: [];
		if (models.length > 0 && catalog?.kind === 'ready' && !catalog.catalog.data.some(model => model.id === AUTO_RAW_MODEL_ID)) {
			models.unshift(toAutomationModel({ id: AUTO_RAW_MODEL_ID, name: localize('cloudAutomations.autoModel', "Auto") }, false));
		}
		return {
			models,
			desiredModelResolution: resolveModelIdentifier(models, desiredModelId, catalog?.kind === 'ready'),
			modelTarget: this.sessionTypeId,
		};
	}

	private async pickWorkspace(token: CancellationToken): Promise<URI | undefined> {
		const store = this.requireStore();
		const resources = new DisposableStore();
		const checkAccount = () => {
			this.assertCurrentStore(store);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (this.gitHubService.enterpriseHost !== undefined) {
				throw new Error(localize('cloudAutomations.githubRequired', "Select a supported repository on GitHub.com."));
			}
		};
		try {
			checkAccount();
			await this.gitHubService.authenticateForRepositoryAccess(token);
			checkAccount();
			const picker = resources.add(this.instantiationService.createInstance(RepositoryPicker));
			const result = await picker.pickRepository(async (query, requestToken) => {
				checkAccount();
				const repositories = await this.gitHubService.getRepositories(getGitHubRepositoryId(query.trim()) ?? query, requestToken);
				checkAccount();
				const results: (string | undefined)[] = [];
				for (let offset = 0; offset < repositories.length; offset += 5) {
					checkAccount();
					results.push(...await Promise.all(repositories.slice(offset, offset + 5).map(async repository => {
						const [owner, repo] = repository.fullName.split('/');
						return await store.isRepositorySelectable({ owner, repo }, requestToken) ? repository.fullName : undefined;
					})));
				}
				return results.filter(repository => repository !== undefined);
			}, {
				allowRepositoryUrl: true,
				placeholder: localize('cloudAutomations.searchRepository', "Search for a repository or paste a repository URL..."),
			}, token);
			checkAccount();
			if (!result) {
				return undefined;
			}
			const repository = getGitHubRepositoryId(result.repository ?? result.cloneUrl ?? '');
			if (!repository) {
				throw new Error(localize('cloudAutomations.githubRequired', "Select a supported repository on GitHub.com."));
			}
			return URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: `/${repository}/HEAD` });
		} finally {
			resources.dispose();
		}
	}

	async refresh(options?: IAutomationRefreshOptions): Promise<void> {
		this.pendingRefreshes.set(this.pendingRefreshes.get() + 1, undefined);
		try {
			await this.refreshCatalogueAndHistory(options);
		} finally {
			this.pendingRefreshes.set(this.pendingRefreshes.get() - 1, undefined);
		}
	}

	private async refreshCatalogueAndHistory(options?: IAutomationRefreshOptions): Promise<void> {
		await this.accountInitialization;
		const account = this.defaultAccountService.currentDefaultAccount;
		const store = account && !asGitHubAccount(account) ? this.requireStore() : this.store.get();
		if (!store) {
			this.historyState.set('unavailable', undefined);
			return;
		}
		this.logService.trace('[CloudAutomations] Definition refresh started');
		try {
			await store.refresh(options);
			if (this.store.get() === store) {
				this.refreshError.set(undefined, undefined);
				this.logService.trace('[CloudAutomations] Definition refresh completed', { definitionCount: store.entries.get().length });
			}
		} catch (error) {
			if (this.store.get() === store && !isCancellationError(error)) {
				this.refreshError.set(error instanceof Error ? error.message : localize('cloudAutomations.refreshFailed', "Cloud automations could not be refreshed."), undefined);
				this.logService.trace('[CloudAutomations] Definition refresh failed', error);
			}
			throw error;
		}
		this.assertCurrentStore(store);
		await this.refreshHistory(options);
	}

	private refreshHistory(options?: IAutomationRefreshOptions): Promise<void> {
		if (this.historyRefresh) {
			return this.historyRefresh;
		}
		const store = this.requireStore();
		this.historyScheduler.cancel();
		this.historyState.set('loading', undefined);
		this.logService.trace('[CloudAutomations] History refresh started');
		this.historyRefresh = (async () => {
			try {
				await store.refreshHistory(options, entry => isAutomationVisible(this.toAutomation(entry), this.showSharedByOthers.get()));
				this.assertCurrentStore(store);
				this.historyState.set('ready', undefined);
				this.logService.trace('[CloudAutomations] History refresh completed', { runCount: store.history.get().length });
			} catch (error) {
				if (this.store.get() === store && !isCancellationError(error)) {
					this.historyState.set('error', undefined);
					this.logService.trace('[CloudAutomations] History refresh failed', error);
				}
				throw error;
			} finally {
				if (this.store.get() === store && !this._store.isDisposed) {
					this.historyRefresh = undefined;
					if (this.historyState.get() === 'ready' && (this.discoveryAttempts > 0 || this.runs.get().some(run => run.status === 'pending' || run.status === 'running'))) {
						this.historyScheduler.schedule();
					}
				}
			}
		})();
		return this.historyRefresh;
	}

	private refreshHistoryInBackground(): void {
		void this.refreshHistory({ background: true }).catch(error => {
			if (!isCancellationError(error)) {
				this.logService.warn('[CloudAutomations] History refresh failed', error);
			}
		});
	}

	getAutomation(id: string): IAutomationDescriptor | undefined {
		return this.catalogue.get().itemsById.get(id)?.automation;
	}

	observeLocalRequest(resource: URI): void {
		if (!this.store.get() || !this.enabled.get() || resource.scheme !== AgentSessionProviders.Cloud) {
			return;
		}
		this.discoveryAttempts = 4;
		this.refreshHistoryInBackground();
	}

	runsFor(id: string): IObservable<readonly IAutomationRun[]> {
		return derived(this, reader => this.runs.read(reader).filter(run => run.automationId === id));
	}

	getActiveRunFor(id: string): IAutomationRun | undefined {
		return this.runs.get().filter(run => run.automationId === id && (run.status === 'pending' || run.status === 'running'))
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
	}

	canRunAutomation(id: string): boolean {
		const automation = this.getAutomation(id);
		return this.canDeleteAutomation(id) && automation?.enabled === true && !hasAutomationEventTrigger(automation.cloudTrigger?.triggers ?? {});
	}

	canUpdateAutomation(id: string): boolean {
		return this.canDeleteAutomation(id);
	}

	canDeleteAutomation(id: string): boolean {
		const store = this.store.get();
		const item = this.catalogue.get().itemsById.get(id);
		return this.canCreateAutomation.get() && !!store && !!item && store.canManageRepository(item.entry.repository);
	}

	async createAutomation(options: ICreateAutomationOptions, guard?: AutomationMutationGuard): Promise<IAutomationDescriptor> {
		const store = this.requireWritableStore();
		this.validateTarget(options.target);
		validateLocalOptions(options);
		if (options.cloudTrigger) {
			this.validateTriggers(options.cloudTrigger.triggers);
		}
		const value: CreateAutomationRequest = {
			name: options.name, description: '', prompt: options.prompt, disabled: !(options.enabled ?? true),
			triggers: options.cloudTrigger?.triggers ?? cloudAutomationTriggers(options.schedule), ...templateMutation(options.sessionTemplate),
			...(options.cloudTrigger ? { require_actor_write_permission: options.cloudTrigger.requireActorWritePermission ?? false } : {}),
			...(options.modelId !== undefined && options.sessionTemplate === undefined ? { model: options.modelId } : {}),
			...(options.ownership === 'repository' ? { ownership: options.ownership } : {}),
		};
		const entry = await store.create(options.target.folderUri, value, guard);
		this.assertCurrentStore(store);
		return this.toAutomation(entry);
	}

	async updateAutomation(id: string, patch: IUpdateAutomationOptions): Promise<IAutomationDescriptor> {
		const store = this.requireWritableStore();
		const { entry } = await store.update(this.requireEntry(id), current => this.updateValue(current, id, patch));
		this.assertCurrentStore(store);
		if (!entry) {
			throw new AutomationUnavailableError(localize('cloudAutomations.missing', "This cloud automation is no longer available. Refresh the catalogue."));
		}
		return this.toAutomation(entry);
	}

	async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor, guard?: AutomationMutationGuard): Promise<IGuardedAutomationUpdateResult> {
		const store = this.requireWritableStore();
		const entry = this.requireEntry(id);
		const result = await store.update(entry, current => {
			const latest = this.toAutomation({ ...entry, definition: current });
			return serializeAutomationEditableState(latest) === serializeAutomationEditableState(expected)
				? this.updateValue(current, id, patch) : undefined;
		}, guard);
		this.assertCurrentStore(store);
		if (!result.entry) {
			return { kind: 'conflict', current: undefined };
		}
		const automation = this.toAutomation(result.entry);
		return result.updated ? { kind: 'updated', automation } : { kind: 'conflict', current: automation };
	}

	async deleteAutomation(id: string, guard?: AutomationMutationGuard): Promise<void> {
		await this.requireWritableStore().delete(this.requireEntry(id), () => {
			this.assertCanManage(id);
			guard?.();
		});
	}

	async runAutomation(id: string, token: CancellationToken = CancellationToken.None): Promise<IAutomationRunRequestResult> {
		const store = this.requireWritableStore();
		const activeRun = this.getActiveRunFor(id);
		if (activeRun) {
			return { kind: 'alreadyRunning', run: activeRun };
		}
		const guard = () => {
			if (!this.canRunAutomation(id)) {
				throw new AutomationUnavailableError(localize('cloudAutomations.runUnavailable', "Only enabled cloud automations can run. Refresh automations before trying again."));
			}
		};
		guard();
		try {
			await store.run(this.requireEntry(id), token, guard);
		} catch (error) {
			if (error instanceof AutomationMutationUncertainError && this.store.get() === store) {
				this.discoveryAttempts = 4;
				this.refreshHistoryInBackground();
			}
			throw error;
		}
		this.assertCurrentStore(store);
		this.discoveryAttempts = 4;
		this.refreshHistoryInBackground();
		return { kind: 'accepted' };
	}

	canStopRun(run: IAutomationRun): boolean {
		return this.canDeleteAutomation(run.automationId) && this.runs.get().some(current => current.id === run.id && (current.status === 'pending' || current.status === 'running'));
	}

	async stopRun(run: IAutomationRun): Promise<void> {
		const store = this.requireWritableStore();
		const entry = store.history.get().find(entry => this.toRun(entry)?.id === run.id);
		if (!entry || !this.canStopRun(run)) {
			throw new AutomationUnavailableError(localize('cloudAutomations.stopUnavailable', "Unable to stop this cloud automation run."));
		}
		await store.stop(entry);
		this.assertCurrentStore(store);
		this.discoveryAttempts = 4;
		this.refreshHistoryInBackground();
	}

	private updateValue(definition: AutomationDetail, id: string, patch: IUpdateAutomationOptions): EditAutomationRequest {
		this.assertCanManage(id);
		validateLocalOptions(patch);
		if (patch.sessionTemplate === null) {
			throw new Error(localize('cloudAutomations.resetUnsupported', "Resetting cloud automation configuration is not supported."));
		}
		const current = this.getAutomation(id)!;
		assertAutomationSessionTemplateAuthority(current, patch);
		if (patch.schedule || patch.cloudTrigger) {
			if (cloudAutomationSchedule(definition.triggers).interval === 'custom') {
				this.validateTriggers(definition.triggers ?? {});
			}
			if (patch.cloudTrigger) {
				this.validateTriggers(patch.cloudTrigger.triggers);
			}
			if (patch.schedule && patch.cloudTrigger) {
				throw new Error(localize('cloudAutomations.conflictingTriggers', "Choose events or a schedule, not both."));
			}
		}
		if (patch.target) {
			this.validateTarget(patch.target);
			if (current.target.kind !== 'workspace' || !isEqual(current.target.folderUri, patch.target.folderUri)) {
				throw new Error(localize('cloudAutomations.repositoryImmutable', "Duplicate this automation to use another repository."));
			}
		}
		let triggers = patch.cloudTrigger && !equals(patch.cloudTrigger.triggers, definition.triggers)
			? patch.cloudTrigger.triggers : patch.schedule ? cloudAutomationTriggers(patch.schedule) : undefined;
		if (triggers?.interval && definition.triggers?.interval) {
			const { types: _types, hour_utc: _hour, minute_utc: _minute, day_of_week: _day, ...otherFields } = definition.triggers.interval;
			triggers = { interval: { ...otherFields, ...triggers.interval } };
		}
		return {
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
			...(patch.enabled !== undefined ? { disabled: !patch.enabled } : {}),
			...(triggers !== undefined ? { triggers } : {}),
			...(patch.cloudTrigger?.requireActorWritePermission !== undefined && patch.cloudTrigger.requireActorWritePermission !== definition.require_actor_write_permission
				? { require_actor_write_permission: patch.cloudTrigger.requireActorWritePermission } : {}),
			...(patch.sessionTemplate !== undefined ? templateMutation(patch.sessionTemplate) : {}),
			...(patch.modelId !== undefined ? { model: patch.modelId ?? '' } : {}),
		};
	}

	private validateTriggers(triggers: Readonly<Record<string, AutomationTrigger>>): void {
		const catalog = this.configuration.triggers?.get();
		if (!catalog || catalog.kind === 'loading') {
			throw new Error(localize('cloudAutomations.triggersLoading', "Available triggers are still loading. Try again when loading is complete."));
		}
		if (catalog.kind === 'error') {
			throw new Error(localize('cloudAutomations.triggersUnavailable', "{0} Retry loading the trigger catalog before saving.", catalog.message));
		}
		if (!canEditAutomationTriggers(triggers, automationTriggerChoices(catalog.definitions))) {
			throw new Error(localize('cloudAutomations.unsupportedEdit', "This automation uses triggers that cannot be edited in Velocity. Open it on GitHub."));
		}
	}

	private validateTarget(target: AutomationTarget): asserts target is Extract<AutomationTarget, { kind: 'workspace' }> {
		if (target.providerId !== this.providerId || target.sessionTypeId !== this.sessionTypeId || target.kind !== 'workspace' || target.isolation.kind !== 'default') {
			throw new Error(localize('cloudAutomations.invalidTarget', "Select a GitHub repository with default isolation for this cloud automation."));
		}
	}

	private requireStore(): GitHubCloudAutomationStore {
		const store = this.store.get();
		if (!store || !this.enabled.get() || this._store.isDisposed) {
			throw new AutomationUnavailableError(localize('cloudAutomations.unavailable', "Sign in to GitHub.com and enable cloud automations before continuing."));
		}
		return store;
	}

	private assertCurrentStore(store: GitHubCloudAutomationStore): void {
		if (this.store.get() !== store || this._store.isDisposed) {
			throw new CancellationError();
		}
	}

	private requireWritableStore(): GitHubCloudAutomationStore {
		const store = this.requireStore();
		if (!this.canCreateAutomation.get()) {
			throw new AutomationUnavailableError(localize('cloudAutomations.refreshRequired', "Refresh cloud automations before submitting another request."));
		}
		return store;
	}

	private requireEntry(id: string): ICloudAutomationEntry {
		this.requireStore();
		const entry = this.catalogue.get().itemsById.get(id)?.entry;
		if (!entry) {
			throw new AutomationUnavailableError(localize('cloudAutomations.missing', "This cloud automation is no longer available. Refresh the catalogue."));
		}
		return entry;
	}

	private assertCanManage(id: string): void {
		if (!this.canDeleteAutomation(id)) {
			throw new AutomationUnavailableError(localize('cloudAutomations.manageUnavailable', "Repository write access is required to manage this automation."));
		}
	}

	private toAutomation(entry: ICloudAutomationEntry): IAutomationDescriptor {
		const { definition, repository } = entry;
		const schedule = cloudAutomationSchedule(definition.triggers);
		const ownership = definition.ownership ?? definition.owner_type ?? 'user';
		const accountName = asGitHubAccount(this.defaultAccountService.currentDefaultAccount)?.accountName;
		return {
			id: JSON.stringify([this.providerId, accountName, repository.owner.toLowerCase(), repository.repo.toLowerCase(), definition.id]),
			name: definition.name, prompt: definition.prompt, schedule,
			cloudTrigger: { triggers: definition.triggers ?? {}, requireActorWritePermission: definition.require_actor_write_permission },
			ownership,
			isCreatedByCurrentUser: !!definition.created_by.login
				&& definition.created_by.login.toLowerCase() === accountName?.toLowerCase(),
			targetDisplay: { label: `${repository.owner}/${repository.repo}`, icon: Codicon.cloud },
			externalResource: URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${repository.owner}/${repository.repo}/agents/automations/${definition.id}` }),
			target: { kind: 'workspace', providerId: this.providerId, sessionTypeId: this.sessionTypeId, isolation: { kind: 'default' }, folderUri: URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: `/${repository.owner}/${repository.repo}/HEAD` }) },
			sessionTemplate: {
				...(definition.model ? { modelId: definition.model } : {}),
				config: { ...(definition.tools ? { tools: definition.tools } : {}), ...(definition.reasoning_effort ? { reasoningEffort: definition.reasoning_effort } : {}) },
			},
			enabled: definition.disabled !== true, createdAt: definition.created_at, updatedAt: definition.updated_at,
		};
	}

	private toRun({ entry, task }: ICloudAutomationHistoryEntry): IAutomationRun | undefined {
		const status = cloudTaskStatus(task);
		if (status === undefined) {
			this.logService.warn(`[CloudAutomations] Skipping run ${task.id} with unsupported state: ${task.state}`);
			return undefined;
		}
		const automationId = this.toAutomation(entry).id;
		return {
			id: JSON.stringify([automationId, task.id]), automationId, status, trigger: 'external',
			startedAt: task.created_at, updatedAt: task.updated_at,
			...(status === 'completed' || status === 'failed' ? { completedAt: task.updated_at } : {}),
			...(status === 'failed' ? { errorMessage: task.status || task.state } : {}),
			...(task.state === 'cancelled' || (task.state as string) === 'canceled' ? { statusDescription: localize('cloudAutomations.cancelled', "Cancelled") } : {}),
			...(task.state === 'waiting_for_user' ? { needsInput: true, statusDescription: localize('cloudAutomations.needsInput', "Needs input on GitHub") } : {}),
			externalResource: URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${entry.repository.owner}/${entry.repository.repo}/tasks/${task.id}` }),
			sessionResource: URI.from({ scheme: AgentSessionProviders.Cloud, path: `/task/${task.id}` }),
		};
	}
}

function toAutomationModel(model: Model, usageBasedBilling: boolean): ILanguageModelChatMetadataAndIdentifier {
	const pricing = readAgentModelPricingMeta({
		id: model.id, name: model.name, provider: COPILOT_VENDOR_ID,
		_meta: createPricingMetaFromBilling(normalizeCAPIBilling(model.billing), model.model_picker_price_category, model.model_picker_category),
	});
	return {
		identifier: model.id,
		metadata: {
			extension: new ExtensionIdentifier(''),
			id: model.id, name: model.id === AUTO_RAW_MODEL_ID ? localize('cloudAutomations.autoModel', "Auto") : model.name, vendor: COPILOT_VENDOR_ID,
			version: model.version ?? '', family: model.capabilities?.family ?? model.id,
			tooltip: model.id === AUTO_RAW_MODEL_ID ? localize('cloudAutomations.autoModelDescription', "Automatically select the best model") : undefined,
			maxInputTokens: model.capabilities?.limits?.max_prompt_tokens ?? 0,
			maxOutputTokens: model.capabilities?.limits?.max_output_tokens ?? 0,
			maxContextWindowTokens: model.capabilities?.limits?.max_context_window_tokens,
			capabilities: { vision: model.capabilities?.supports?.vision ?? false, toolCalling: model.capabilities?.supports?.tool_calls ?? false },
			isUserSelectable: true, isDefaultForLocation: {},
			pricing: !usageBasedBilling && pricing.multiplierNumeric !== undefined ? `${pricing.multiplierNumeric}x` : undefined,
			multiplierNumeric: pricing.multiplierNumeric,
			inputCost: pricing.inputCost, outputCost: pricing.outputCost, cacheCost: pricing.cacheCost, cacheWriteCost: pricing.cacheWriteCost,
			longContextInputCost: pricing.longContextInputCost, longContextOutputCost: pricing.longContextOutputCost,
			longContextCacheCost: pricing.longContextCacheCost, longContextCacheWriteCost: pricing.longContextCacheWriteCost,
			priceCategory: pricing.priceCategory, category: pricing.category, promo: pricing.promo,
		},
	};
}

function toToolCatalog(catalog: CloudAutomationToolCatalog | undefined, available: boolean): AutomationToolCatalog {
	if (!available) {
		return { kind: 'error', message: localize('cloudAutomations.toolsUnavailable', "Cloud automations are unavailable.") };
	}
	if (catalog?.kind === 'error') {
		return { kind: 'error', message: localize('cloudAutomations.toolsLoadFailed', "Available tools could not be loaded.") };
	}
	if (catalog?.kind !== 'ready') {
		return { kind: 'loading' };
	}
	return {
		kind: 'ready',
		groups: catalog.groups.map(group => ({
			id: group.id,
			label: group.name || group.title || group.id,
			tools: group.tools.map(tool => ({ id: tool.id, label: tool.name || tool.title || tool.id, description: tool.description || undefined })),
		})),
	};
}

function validateLocalOptions(options: IUpdateAutomationOptions): void {
	if (options.mode !== undefined || options.permissionLevel !== undefined) {
		throw new Error(localize('cloudAutomations.localConfiguration', "Cloud automations do not support local mode or approval settings."));
	}
	if (options.disableConditions?.length) {
		throw new Error(localize('cloudAutomations.endDates', "Cloud automations do not support end dates."));
	}
	if ((options.name !== undefined && !options.name.trim()) || (options.prompt !== undefined && !options.prompt.trim())) {
		throw new Error(localize('cloudAutomations.requiredFields', "An automation name and prompt are required."));
	}
}

function templateMutation(template: IAutomationSessionTemplate | undefined): EditAutomationRequest {
	const tools = template?.config?.tools;
	const reasoning = template?.config?.reasoningEffort;
	if (template?.agent || template?.modelConfiguration || Object.keys(template?.config ?? {}).some(key => key !== 'tools' && key !== 'reasoningEffort')
		|| (tools !== undefined && !isStringArray(tools)) || (reasoning !== undefined && typeof reasoning !== 'string')) {
		throw new Error(localize('cloudAutomations.unsupportedConfiguration', "This session configuration is not supported by cloud automations."));
	}
	return { model: template?.modelId ?? '', ...(isStringArray(tools) ? { tools } : {}), ...(typeof reasoning === 'string' ? { reasoning_effort: reasoning } : {}) };
}

export function cloudAutomationSchedule(triggers: AutomationDetail['triggers']): IAutomationSchedule {
	const base = { scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0, timeZone: 'UTC' as const };
	if (Object.keys(triggers ?? {}).length === 0) {
		return { ...base, interval: 'manual' };
	}
	const trigger = triggers?.interval;
	if (Object.keys(triggers ?? {}).length !== 1 || !trigger || trigger.types?.length !== 1) {
		return { ...base, interval: 'custom' };
	}
	const interval = trigger.types[0];
	if (interval === 'hourly') {
		return { ...base, interval };
	}
	const hour = trigger.hour_utc;
	const minute = trigger.minute_utc ?? 0;
	const day = trigger.day_of_week ?? 0;
	if ((interval === 'daily' || interval === 'weekly') && typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour < 24
		&& typeof minute === 'number' && [0, 15, 30, 45].includes(minute)
		&& typeof day === 'number' && Number.isInteger(day) && day >= 0 && day < 7) {
		return { ...base, interval, scheduleHour: hour, scheduleMinute: minute, scheduleDay: day };
	}
	return { ...base, interval: 'custom' };
}

export function cloudAutomationTriggers(schedule: IAutomationSchedule): Readonly<Record<string, AutomationTrigger>> {
	if (schedule.interval === 'manual') {
		return {};
	}
	if (schedule.interval === 'hourly') {
		return { interval: { types: ['hourly'] } };
	}
	const minute = schedule.scheduleMinute;
	if (schedule.timeZone !== 'UTC' || (schedule.interval !== 'daily' && schedule.interval !== 'weekly') || !Number.isInteger(schedule.scheduleHour) || schedule.scheduleHour < 0 || schedule.scheduleHour > 23
		|| (minute !== 0 && minute !== 15 && minute !== 30 && minute !== 45) || !Number.isInteger(schedule.scheduleDay) || schedule.scheduleDay < 0 || schedule.scheduleDay > 6) {
		throw new Error(localize('cloudAutomations.invalidSchedule', "Choose a daily or weekly UTC schedule with minutes 00, 15, 30, or 45."));
	}
	return { interval: { types: [schedule.interval], hour_utc: schedule.scheduleHour, minute_utc: minute, ...(schedule.interval === 'weekly' ? { day_of_week: schedule.scheduleDay } : {}) } };
}

function cloudTaskStatus(task: Task): IAutomationRun['status'] | undefined {
	const state: string = task.state;
	switch (state) {
		case 'queued': return 'pending';
		case 'in_progress': case 'running': case 'waiting_for_user': return 'running';
		case 'completed': case 'idle': case 'cancelled': case 'canceled': return 'completed';
		case 'failed': case 'timed_out': case 'error': return 'failed';
		default: return undefined;
	}
}
