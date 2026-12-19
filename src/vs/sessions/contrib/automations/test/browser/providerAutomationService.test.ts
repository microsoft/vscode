/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IAutomationDescriptor, IAutomationRun } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, AutomationMutationGuard, AutomationUnavailableError, AutomationUnavailableReasonCode, IAutomationRefreshOptions, ICreateAutomationOptions, IUpdateAutomationOptions, serializeAutomationEditableState } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider, ISessionsProviderAutomations } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ProviderAutomationService } from '../../../../../workbench/contrib/sessions/browser/automations/providerAutomationService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';

function automation(providerId: string): IAutomationDescriptor {
	return {
		id: `${providerId}-automation`,
		name: 'Review',
		prompt: 'Review changes',
		schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
		target: { kind: 'workspace', folderUri: URI.file('/workspace'), providerId, sessionTypeId: 'copilotcli', isolation: { kind: 'default' } },
		enabled: true,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		nextRunAt: '2026-01-02T09:00:00.000Z',
	};
}

class TestAuthority extends mock<ISessionsProviderAutomations>() {
	override readonly isRefreshing = observableValue(this, false);
	override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
	override readonly enabled = observableValue(this, true);
	override readonly catalogueState = observableValue<AutomationCatalogueState>(this, 'ready');
	override readonly canCreateAutomation = this.catalogueState.map(state => state === 'ready');
	override readonly unavailableReason = observableValue<string | undefined>(this, undefined);
	override readonly unavailableReasonCode = observableValue<AutomationUnavailableReasonCode | undefined>(this, undefined);
	override readonly automations;
	override readonly runs = observableValue<readonly IAutomationRun[]>(this, []);
	readonly calls: string[] = [];
	readonly refreshOptions: (IAutomationRefreshOptions | undefined)[] = [];
	readonly retainedHistory = new Map<string, 'retained' | 'deleting'>();

	override async refresh(options?: IAutomationRefreshOptions): Promise<void> {
		this.refreshOptions.push(options);
	}

	constructor(readonly providerId: string) {
		super();
		this.automations = observableValue<readonly IAutomationDescriptor[]>(this, [automation(providerId)]);
	}

	override getAutomation(id: string) {
		return this.automations.get().find(automation => automation.id === id);
	}

	override runsFor(id: string) {
		return derived(reader => this.runs.read(reader).filter(run => run.automationId === id));
	}

	override canRunAutomation(id: string): boolean { return this.canCreateAutomation.get() && !!this.getAutomation(id); }
	override canUpdateAutomation(id: string): boolean { return this.canRunAutomation(id); }
	override canDeleteAutomation(id: string): boolean { return this.canRunAutomation(id); }
	override getAutomationHistoryName(id: string): string | undefined { return this.retainedHistory.has(id) ? 'Deleted review' : undefined; }
	override getAutomationHistoryState(id: string) { return this.retainedHistory.get(id); }
	override canDeleteAutomationHistory(id: string): boolean { return this.retainedHistory.has(id); }
	override async deleteAutomationHistory(id: string): Promise<void> {
		this.calls.push('deleteHistory');
		this.retainedHistory.delete(id);
	}
	override getActiveRunFor(id: string) { return this.runs.get().find(run => run.automationId === id && run.status === 'running'); }

	override async createAutomation(options: ICreateAutomationOptions, guard?: AutomationMutationGuard) {
		guard?.();
		this.calls.push('create');
		return { ...automation(this.providerId), ...options, enabled: options.enabled ?? true };
	}

	override async updateAutomation(id: string, patch: IUpdateAutomationOptions) {
		this.calls.push('update');
		const current = this.getAutomation(id)!;
		return { ...current, name: patch.name ?? current.name, target: patch.target ?? current.target, enabled: patch.enabled ?? current.enabled };
	}

	override async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor, guard?: AutomationMutationGuard) {
		const current = this.getAutomation(id);
		if (!current || serializeAutomationEditableState(current) !== serializeAutomationEditableState(expected)) {
			return { kind: 'conflict', current } as const;
		}
		guard?.();
		return { kind: 'updated', automation: await this.updateAutomation(id, patch) } as const;
	}

	override async deleteAutomation(_id: string, guard?: AutomationMutationGuard) {
		guard?.();
		this.calls.push('delete');
	}

	override async runAutomation(id: string) {
		this.calls.push('run');
		return { kind: 'alreadyRunning', run: this.getActiveRunFor(id)! } as const;
	}
}

suite('ProviderAutomationService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(providers: ISessionsProvider[] = [], settled = true, requestTrust?: IWorkspaceTrustRequestService['requestResourcesTrust']) {
		const changed = disposables.add(new Emitter<ISessionsProvidersChangeEvent>());
		const initialProvidersSettled = observableValue('settled', settled);
		const providerService = upcastPartial<ISessionsProvidersService>({
			onDidChangeProviders: changed.event,
			getProviders: () => providers,
			getProvider: <T extends ISessionsProvider>(id: string) => providers.find(provider => provider.id === id) as T | undefined,
		});
		const sessionsManagement = upcastPartial<ISessionsManagementService>({
			resolveWorkspace: (_uri, providerId) => providerId ? { providerId, workspace: upcastPartial<ISessionWorkspace>({ requiresWorkspaceTrust: !!requestTrust }) } : undefined,
			getRemoteHostLabel: () => undefined,
		});
		return {
			service: disposables.add(new ProviderAutomationService(initialProvidersSettled, providerService, sessionsManagement,
				requestTrust ? upcastPartial<IWorkspaceTrustRequestService>({ requestResourcesTrust: requestTrust }) : new class extends mock<IWorkspaceTrustRequestService>() { }())),
			initialProvidersSettled,
			addProvider: (provider: ISessionsProvider) => {
				providers.push(provider);
				changed.fire({ added: [provider], removed: [] });
			},
			removeProvider: (provider: ISessionsProvider) => {
				providers = providers.filter(candidate => candidate !== provider);
				changed.fire({ added: [], removed: [provider] });
			},
		};
	}

	test('requires workspace trust before creating, editing, enabling, or running an automation', async () => {
		const local = new TestAuthority('local');
		const current = automation('local');
		const requested: URI[] = [];
		let trusted = false;
		const { service } = setup([provider(local)], true, async ({ uri }) => {
			requested.push(uri);
			return trusted;
		});

		await assert.rejects(service.createAutomation(current), /trusted workspace/);
		await assert.rejects(service.updateAutomationIfUnchanged(current.id, { prompt: 'Review the diff' }, current), /trusted workspace/);
		await assert.rejects(service.runAutomation(current.id), /trusted workspace/);
		await service.updateAutomationIfUnchanged(current.id, { enabled: false }, current);
		const paused = { ...current, enabled: false };
		local.automations.set([paused], undefined);
		await assert.rejects(service.updateAutomationIfUnchanged(current.id, { enabled: true }, paused), /trusted workspace/);
		trusted = true;
		await service.createAutomation(current);
		assert.deepStrictEqual({ requested: requested.map(uri => uri.path), calls: local.calls }, {
			requested: Array(5).fill('/workspace'),
			calls: ['update', 'create'],
		});
	});

	test('does not run an automation whose workspace changes while trust is requested', async () => {
		const local = new TestAuthority('local');
		const current = automation('local');
		const target = current.target;
		assert.ok(target.kind === 'workspace');
		const { service } = setup([provider(local)], true, async () => {
			local.automations.set([{ ...current, target: { ...target, folderUri: URI.file('/other') } }], undefined);
			return true;
		});

		await assert.rejects(service.runAutomation(current.id), /changed before it could be run/);
		assert.deepStrictEqual(local.calls, []);
	});

	function provider(store: TestAuthority): ISessionsProvider {
		return upcastPartial<ISessionsProvider>({ id: store.providerId, label: store.providerId, automations: store });
	}

	test('settles a provider-less window as unavailable, not empty-ready or perpetually loading', () => {
		const { service, initialProvidersSettled } = setup([], false);
		const states: AutomationCatalogueState[] = [];
		disposables.add(autorun(reader => states.push(service.catalogueState.read(reader))));
		initialProvidersSettled.set(true, undefined);
		assert.deepStrictEqual(states, ['loading', 'unavailable']);
	});

	test('history completeness is reactive and independent of definition readiness', () => {
		const cloud = new TestAuthority('cloud');
		const { service } = setup([provider(cloud)]);
		const states: AutomationCatalogueState[] = [];
		disposables.add(autorun(reader => states.push(service.historyState.read(reader))));
		cloud.historyState.set('loading', undefined);
		cloud.historyState.set('error', undefined);
		assert.deepStrictEqual({ states, catalogue: service.catalogueState.get(), canRun: service.canRunAutomation('cloud-automation') },
			{ states: ['ready', 'loading', 'error'], catalogue: 'ready', canRun: true });
		cloud.enabled.set(false, undefined);
		assert.strictEqual(service.historyState.get(), 'ready');
	});

	test('routes background refresh options without changing explicit refresh behavior', async () => {
		const cloud = new TestAuthority('cloud');
		const { service } = setup([provider(cloud)]);
		await service.refresh({ background: true });
		await service.refresh();
		assert.deepStrictEqual(cloud.refreshOptions, [{ background: true }, undefined]);
	});

	test('full refresh activity aggregates providers independently of history-only polling', () => {
		const cloud = new TestAuthority('cloud');
		const local = new TestAuthority('local');
		const { service } = setup([provider(cloud), provider(local)]);
		const states: boolean[] = [];
		disposables.add(autorun(reader => states.push(service.isRefreshing.read(reader))));
		cloud.isRefreshing.set(true, undefined);
		local.catalogueState.set('loading', undefined);
		cloud.isRefreshing.set(false, undefined);
		cloud.historyState.set('loading', undefined);
		local.catalogueState.set('ready', undefined);
		assert.strictEqual(service.isRefreshing.get(), false, 'history-only polling is not a full refresh');
		cloud.historyState.set('error', undefined);
		cloud.isRefreshing.set(true, undefined);
		cloud.enabled.set(false, undefined);
		assert.deepStrictEqual(states, [false, true, false, true, false]);
	});

	test('routes customization choices to the target owner, not the saved automation owner', async () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('remote');
		const choices = [{ id: 'plugin', label: 'Plugin', selected: true, outdated: false }];
		const requests: { providerId: string | undefined; existingId: string | undefined; token: CancellationToken }[] = [];
		const remoteProvider = upcastPartial<ISessionsProvider>({
			id: remote.providerId, label: remote.providerId,
			automations: upcastPartial<ISessionsProviderAutomations>({
				getCustomizationChoices: async (target, existingId, token) => {
					requests.push({ providerId: target.providerId, existingId, token });
					return choices;
				},
			}),
		});
		const { service } = setup([provider(local), remoteProvider]);
		assert.deepStrictEqual({
			remote: await service.getCustomizationChoices(automation('remote').target, 'local-automation', CancellationToken.None),
			unsupported: await service.getCustomizationChoices(automation('local').target, undefined, CancellationToken.None),
			missing: await service.getCustomizationChoices(automation('missing').target, undefined, CancellationToken.None),
			requests,
		}, {
			remote: choices, unsupported: undefined, missing: undefined,
			requests: [{ providerId: 'remote', existingId: 'local-automation', token: CancellationToken.None }],
		});
	});

	test('aggregates availability while retaining independent multi-host operations', async () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('remote');
		remote.catalogueState.set('unavailable', undefined);
		const { service } = setup([provider(local), provider(remote)]);
		await service.createAutomation(automation('local'));
		assert.deepStrictEqual({
			state: service.catalogueState.get(),
			available: service.availableProviders.get(),
			unavailable: service.unavailableProviders.get(),
			local: service.canRunAutomation('local-automation'),
			remote: service.canRunAutomation('remote-automation'),
			calls: [local.calls, remote.calls],
		}, {
			state: 'unavailable',
			available: [{ id: 'local', label: 'local' }],
			unavailable: [{ id: 'remote', label: 'remote' }],
			local: true,
			remote: false,
			calls: [['create'], []],
		});
	});

	test('hidden offline environments do not affect catalogue availability and reappear when visible', () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('agenthost-mission-control');
		remote.catalogueState.set('unavailable', undefined);
		remote.unavailableReasonCode.set('disconnected', undefined);
		const visibility = observableValue('visibility', false);
		const { service } = setup([provider(local), upcastPartial<IAgentHostSessionsProvider>({
			...provider(remote),
			isVisibleInEnvironmentPicker: visibility,
		})]);
		const states: { catalogue: AutomationCatalogueState; unavailable: string[] }[] = [];
		disposables.add(autorun(reader => states.push({
			catalogue: service.catalogueState.read(reader),
			unavailable: service.unavailableProviders.read(reader).map(provider => provider.id),
		})));
		visibility.set(true, undefined);
		visibility.set(false, undefined);
		assert.deepStrictEqual(states, [
			{ catalogue: 'ready', unavailable: [] },
			{ catalogue: 'unavailable', unavailable: [remote.providerId] },
			{ catalogue: 'ready', unavailable: [] },
		]);
	});

	test('environment visibility filters all catalogue aggregates without withdrawing explicit command routes', async () => {
		const host = new TestAuthority('agenthost-environment');
		const run: IAutomationRun = { id: 'run', automationId: `${host.providerId}-automation`, status: 'running', trigger: 'manual', startedAt: '2026-01-02T00:00:00Z' };
		host.runs.set([run], undefined);
		host.historyState.set('error', undefined);
		host.isRefreshing.set(true, undefined);
		const visibility = observableValue('visibility', true);
		const { service } = setup([upcastPartial<IAgentHostSessionsProvider>({
			...provider(host),
			isVisibleInEnvironmentPicker: visibility,
		})]);
		const states: object[] = [];
		disposables.add(autorun(reader => states.push({
			catalogue: service.catalogueState.read(reader),
			available: service.availableProviders.read(reader).map(provider => provider.id),
			automations: service.automations.read(reader).map(automation => automation.id),
			runs: service.runs.read(reader).map(run => run.id),
			history: service.historyState.read(reader),
			refreshing: service.isRefreshing.read(reader),
		})));
		visibility.set(false, undefined);
		await service.refresh();
		await service.updateAutomation(run.automationId, { name: 'Changed' });
		assert.deepStrictEqual({ states, refreshes: host.refreshOptions, calls: host.calls, automationId: service.getAutomation(run.automationId)?.id }, {
			states: [
				{ catalogue: 'ready', available: [host.providerId], automations: [run.automationId], runs: [run.id], history: 'error', refreshing: true },
				{ catalogue: 'unavailable', available: [], automations: [], runs: [], history: 'ready', refreshing: false },
			],
			refreshes: [],
			calls: ['update'],
			automationId: run.automationId,
		});
	});

	test('hiding an available host only removes it from creation choices, not its catalogue, runs or refresh', async () => {
		const host = new TestAuthority('agenthost-ssh');
		const run: IAutomationRun = { id: 'run', automationId: `${host.providerId}-automation`, status: 'running', trigger: 'manual', startedAt: '2026-01-02T00:00:00Z' };
		host.runs.set([run], undefined);
		host.historyState.set('error', undefined);
		host.isRefreshing.set(true, undefined);
		const visibility = observableValue('visibility', true);
		const availability = observableValue('availability', true);
		const { service } = setup([upcastPartial<IAgentHostSessionsProvider>({
			...provider(host), isVisibleInEnvironmentPicker: visibility, isAvailableInEnvironmentPicker: availability,
		})]);
		const snapshot = () => ({
			catalogue: service.catalogueState.get(), choices: service.availableProviders.get().map(provider => provider.id),
			automations: service.automations.get().map(automation => automation.id),
			runs: service.runsFor(run.automationId).get().map(run => run.id),
			history: service.historyState.get(), refreshing: service.isRefreshing.get(),
			unavailable: service.unavailableProviders.get().map(provider => provider.id),
		});
		const shown = snapshot();
		visibility.set(false, undefined);
		const hidden = snapshot();
		await service.refresh();
		await service.updateAutomation(run.automationId, { name: 'Changed' });
		await service.runAutomation(run.automationId);
		host.catalogueState.set('unavailable', undefined);
		const disconnected = snapshot();
		host.catalogueState.set('ready', undefined);
		visibility.set(true, undefined);
		assert.deepStrictEqual({ shown, hidden, disconnected, restored: snapshot(), refreshes: host.refreshOptions, calls: host.calls }, {
			shown: { catalogue: 'ready', choices: [host.providerId], automations: [run.automationId], runs: [run.id], history: 'error', refreshing: true, unavailable: [] },
			hidden: { catalogue: 'ready', choices: [], automations: [run.automationId], runs: [run.id], history: 'error', refreshing: true, unavailable: [] },
			disconnected: { catalogue: 'unavailable', choices: [], automations: [run.automationId], runs: [run.id], history: 'error', refreshing: true, unavailable: [host.providerId] },
			restored: shown, refreshes: [undefined], calls: ['update', 'run'],
		});
		availability.set(false, undefined);
		assert.deepStrictEqual({ automations: service.automations.get(), runs: service.runs.get() }, { automations: [], runs: [] });
	});

	test('session-only environments are excluded from the catalogue', () => {
		const local = new TestAuthority('local');
		const environment = new TestAuthority('agenthost-github-environment');
		environment.catalogueState.set('unavailable', undefined);
		const { service } = setup([provider(local), { ...provider(environment), supportsWorkspaceSelection: false }]);
		assert.deepStrictEqual({
			catalogue: service.catalogueState.get(),
			unavailable: service.unavailableProviders.get(),
			available: service.availableProviders.get(),
			automations: service.automations.get(),
		}, {
			catalogue: 'ready',
			unavailable: [],
			available: [{ id: local.providerId, label: local.providerId }],
			automations: [automation(local.providerId)],
		});
	});

	test('provider registration and capability changes update creation availability', () => {
		const { service, addProvider } = setup();
		const store = new TestAuthority('local');
		const available: string[][] = [];
		disposables.add(autorun(reader => available.push(service.availableProviders.read(reader).map(provider => provider.id))));
		addProvider(provider(store));
		store.catalogueState.set('unavailable', undefined);
		assert.deepStrictEqual(available, [[], ['local'], []]);
	});

	test('provider registration and removal update every catalogue projection', () => {
		const { service, addProvider, removeProvider } = setup();
		const local = provider(new TestAuthority('local'));
		const remote = new TestAuthority('remote');
		remote.catalogueState.set('unavailable', undefined);
		remote.historyState.set('error', undefined);
		remote.isRefreshing.set(true, undefined);
		remote.runs.set([{
			id: 'remote-run', automationId: 'remote-automation', status: 'running', trigger: 'manual', startedAt: '2026-01-02T00:00:00Z',
		}], undefined);
		const remoteProvider = provider(remote);
		const states: object[] = [];
		disposables.add(autorun(reader => states.push({
			catalogue: service.catalogueState.read(reader),
			available: service.availableProviders.read(reader).map(provider => provider.id),
			unavailable: service.unavailableProviders.read(reader).map(provider => provider.id),
			automations: service.automations.read(reader).map(automation => automation.id),
			runs: service.runs.read(reader).map(run => run.id),
			history: service.historyState.read(reader),
			refreshing: service.isRefreshing.read(reader),
		})));
		addProvider(local);
		addProvider(remoteProvider);
		removeProvider(remoteProvider);
		removeProvider(local);
		assert.deepStrictEqual(states, [
			{ catalogue: 'unavailable', available: [], unavailable: [], automations: [], runs: [], history: 'ready', refreshing: false },
			{ catalogue: 'ready', available: ['local'], unavailable: [], automations: ['local-automation'], runs: [], history: 'ready', refreshing: false },
			{ catalogue: 'unavailable', available: ['local'], unavailable: ['remote'], automations: ['local-automation', 'remote-automation'], runs: ['remote-run'], history: 'error', refreshing: true },
			{ catalogue: 'ready', available: ['local'], unavailable: [], automations: ['local-automation'], runs: [], history: 'ready', refreshing: false },
			{ catalogue: 'unavailable', available: [], unavailable: [], automations: [], runs: [], history: 'ready', refreshing: false },
		]);
	});

	test('disabled provider is absent from every aggregate and command route without affecting other hosts', async () => {
		const local = new TestAuthority('local');
		const cloud = new TestAuthority('cloud');
		const { service } = setup([provider(local), provider(cloud)]);
		const catalogues: string[][] = [];
		disposables.add(autorun(reader => catalogues.push(service.automations.read(reader).map(item => item.id))));
		cloud.enabled.set(false, undefined);
		await assert.rejects(service.createAutomation(automation('cloud')), AutomationUnavailableError);
		await assert.rejects(service.runAutomation('cloud-automation'), AutomationUnavailableError);
		await service.createAutomation(automation('local'));
		assert.deepStrictEqual({
			catalogues, cloud: service.getAutomation('cloud-automation'), available: service.availableProviders.get(),
			canCreate: service.canCreateAutomation('cloud'), canRun: service.canRunAutomation('cloud-automation'), calls: [local.calls, cloud.calls],
		}, {
			catalogues: [['local-automation', 'cloud-automation'], ['local-automation']], cloud: undefined, available: [{ id: 'local', label: 'local' }],
			canCreate: false, canRun: false, calls: [['create'], []],
		});
	});

	test('preserves incompatible host upgrade guidance in the unavailable catalogue', () => {
		const host = new TestAuthority('remote');
		host.catalogueState.set('unavailable', undefined);
		host.unavailableReason.set('Update the remote Agent Host.', undefined);
		host.unavailableReasonCode.set('incompatible', undefined);
		const { service } = setup([provider(host)]);
		assert.deepStrictEqual(service.unavailableProviders.get(), [{
			id: 'remote', label: 'remote', unavailableReason: 'Update the remote Agent Host.', unavailableReasonCode: 'incompatible',
		}]);
	});

	test('updates reason codes independently and excludes initializing providers', () => {
		const host = new TestAuthority('remote');
		host.catalogueState.set('unavailable', undefined);
		host.unavailableReasonCode.set('disconnected', undefined);
		const { service } = setup([provider(host)]);
		const reasons: (AutomationUnavailableReasonCode | undefined)[][] = [];
		disposables.add(autorun(reader => reasons.push(service.unavailableProviders.read(reader).map(provider => provider.unavailableReasonCode))));
		host.unavailableReasonCode.set('unsupported', undefined);
		host.catalogueState.set('loading', undefined);
		host.unavailableReasonCode.set('initializing', undefined);

		assert.deepStrictEqual(reasons, [['disconnected'], ['unsupported'], []]);
	});

	test('catalogue errors and loading are not hidden by ready providers', () => {
		const first = new TestAuthority('first');
		const second = new TestAuthority('second');
		const { service } = setup([provider(first), provider(second)]);
		const states: AutomationCatalogueState[] = [];
		disposables.add(autorun(reader => states.push(service.catalogueState.read(reader))));
		first.catalogueState.set('loading', undefined);
		second.catalogueState.set('error', undefined);
		first.catalogueState.set('unavailable', undefined);
		second.catalogueState.set('ready', undefined);
		assert.deepStrictEqual(states, ['ready', 'loading', 'error', 'unavailable']);
	});

	test('missing, unsupported and disconnected providers cannot recreate browser automations', async () => {
		const disconnected = new TestAuthority('disconnected');
		disconnected.catalogueState.set('unavailable', undefined);
		const { service } = setup([provider(disconnected), upcastPartial<ISessionsProvider>({ id: 'non-ahp', label: 'Non-AHP' })]);
		for (const id of [undefined, 'missing', 'non-ahp', 'disconnected']) {
			const options = automation(id ?? 'missing');
			await assert.rejects(service.createAutomation({ ...options, target: { kind: 'workspace', folderUri: URI.file('/workspace'), providerId: id, isolation: { kind: 'default' } } }), AutomationUnavailableError);
		}
		assert.deepStrictEqual(disconnected.calls, []);
	});

	test('routes manual dispatch, edits and deletion only to the owning host', async () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('remote');
		const { service } = setup([provider(local), provider(remote)]);
		const run: IAutomationRun = { id: 'remote-run', automationId: 'remote-automation', status: 'running', trigger: 'manual', startedAt: '2026-01-02T00:00:00Z' };
		remote.runs.set([run], undefined);
		await service.updateAutomation('remote-automation', { name: 'Changed' });
		const result = await service.runAutomation('remote-automation');
		await service.deleteAutomation('remote-automation');
		assert.deepStrictEqual({ result, history: service.runsFor('remote-automation').get(), calls: [local.calls, remote.calls] }, {
			result: { kind: 'alreadyRunning', run }, history: [run], calls: [[], ['update', 'run', 'delete']],
		});
	});

	test('routes retained history deletion and retry only to the owning host', async () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('remote');
		remote.automations.set([], undefined);
		remote.retainedHistory.set('remote-automation', 'retained');
		const { service } = setup([provider(local), provider(remote)]);

		await service.deleteAutomationHistory('remote-automation');

		assert.deepStrictEqual({
			state: service.getAutomationHistoryState('remote-automation'),
			calls: [local.calls, remote.calls],
		}, {
			state: undefined,
			calls: [[], ['deleteHistory']],
		});
	});

	test('rejects cross-host retargeting before ordinary or guarded mutation', async () => {
		const local = new TestAuthority('local');
		const remote = new TestAuthority('remote');
		const { service } = setup([provider(local), provider(remote)]);
		const original = automation('local');
		const patch = { name: 'Changed', target: automation('remote').target };
		await assert.rejects(service.updateAutomation(original.id, patch), /Duplicate/);
		await assert.rejects(service.updateAutomationIfUnchanged(original.id, patch, original), /Duplicate/);
		assert.deepStrictEqual({ original: service.getAutomation(original.id), calls: [local.calls, remote.calls] }, { original, calls: [[], []] });
	});

	test('stale guarded updates conflict before cross-host eligibility is checked', async () => {
		const local = new TestAuthority('local');
		const { service } = setup([provider(local)]);
		const current = automation('local');
		const result = await service.updateAutomationIfUnchanged(current.id, { target: automation('remote').target }, { ...current, name: 'Stale' });
		assert.deepStrictEqual({ result, calls: local.calls }, { result: { kind: 'conflict', current }, calls: [] });
	});

	test('preserves same-host workspace and agent edits', async () => {
		const local = new TestAuthority('local');
		const { service } = setup([provider(local)]);
		const current = automation('local');
		const target = { kind: 'quickChat', providerId: 'local', sessionTypeId: 'claude' } as const;
		const result = await service.updateAutomationIfUnchanged(current.id, { target }, current);
		assert.deepStrictEqual({ result, calls: local.calls }, { result: { kind: 'updated', automation: { ...current, target } }, calls: ['update'] });
	});

	test('window startup and elapsed schedules never dispatch runs', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const local = new TestAuthority('local');
		const { service } = setup([provider(local)]);
		await timeout(24 * 60 * 60 * 1000);
		assert.deepStrictEqual({ calls: local.calls, runs: service.runs.get(), definitions: service.automations.get() }, {
			calls: [], runs: [], definitions: [automation('local')],
		});
	}));
});
