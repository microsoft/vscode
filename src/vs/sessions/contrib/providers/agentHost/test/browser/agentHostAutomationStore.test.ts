/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AutomationDisableConditionKind, AutomationTargetKind } from '../../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { safeIntl } from '../../../../../../base/common/date.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { type IReference } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { getAgentHostExtensionInitializeResultMeta } from '../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { nextAutomationCronOccurrence } from '../../../../../../platform/agentHost/common/automationCron.js';
import { AgentHostScheduledChatExistingConversationCapabilityMetaKey, getAgentHostScheduledChat, withAgentHostAutomationHistoryState, withAgentHostOneTimeRun, withAgentHostScheduledChat } from '../../../../../../platform/agentHost/common/meta/agentHostAutomationsMeta.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { isAutomationAfterDateExpired } from '../../../../../../platform/agentHost/common/automationDisableConditions.js';
import { AutomationCatalogSubscription, type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ActionType, type ActionEnvelope } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { AutomationMisfirePolicy, AutomationOperation, AutomationRunOriginKind, AutomationRunStatus, AutomationTriggerKind, CustomizationEnablementKind, CustomizationType, MessageAttachmentKind, MessageKind, type Message, type AutomationEntry, type AutomationRunSummary, type AutomationState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { AUTOMATION_CATALOG_URI, StateComponents, type ClientPluginCustomization } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { AgentHostAutomationStore, type IAgentHostAutomationBoundaryMapper } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostAutomationStore.js';
import { type IAgentCustomizationScope, IAgentHostActiveClientService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import type { ISyncedCustomizationOrigin } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/syncedCustomizationBundler.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { ReconnectableAgentHostAutomationStore } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/reconnectableAgentHostAutomationStore.js';
import { IAgentPluginService } from '../../../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import type { IAgentPlugin } from '../../../../../../workbench/contrib/chat/common/plugins/agentPluginModel.js';
import { AutomationUnavailableError, type AutomationCatalogueState } from '../../../../../../workbench/contrib/chat/common/automations/automationService.js';
import type { IAutomationDescriptor, IAutomationRun } from '../../../../../../workbench/contrib/chat/common/automations/automation.js';
import { ProviderAutomationService } from '../../../../../../workbench/contrib/sessions/browser/automations/providerAutomationService.js';
import { AutomationRunner } from '../../../../../../workbench/contrib/sessions/browser/automations/automationRunner.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';

class TestAutomationConnection {

	private readonly _onDidAction = new Emitter<ActionEnvelope>();
	readonly onDidAction = this._onDidAction.event;
	private readonly _onDidCatalogChange = new Emitter<AutomationState>();
	private readonly _onDidCatalogError = new Emitter<Error>();
	private _catalog: AutomationState = { entries: [] };
	private _catalogError: Error | undefined;
	private _catalogAvailable: boolean;
	private _serverSeq = 0;
	private readonly _realSubscription: AutomationCatalogSubscription | undefined;

	readonly initializeResult;
	readonly runRequests: string[] = [];
	lastRunResource = '';
	readonly dispatched: { readonly channel: string; readonly action: Parameters<IAgentConnection['dispatch']>[1] }[] = [];
	subscribedChannel: string | undefined;
	runPrimarySession: string | undefined = 'mock:/session';
	readonly runRequested = new DeferredPromise<void>();
	runAdmissionBarrier: Promise<void> | undefined;
	suppressCreatePublication = false;
	suppressUpdatePublication = false;
	publishUpdateThroughSnapshot = false;
	updateError: Error | undefined;
	beforeUpdate: (() => void) | undefined;
	readonly createRequested = new DeferredPromise<void>();
	readonly updateRequested = new DeferredPromise<void>();
	readonly historyDeletes: { resource: string; deleteHistory: boolean; sessions: string[]; requestId?: string }[] = [];
	readonly historyDeletionReceipts = new Map<string, readonly string[]>();
	readonly historyDeletionAcknowledgements: string[] = [];
	readonly historyDeletionAcknowledged = new DeferredPromise<void>();
	readonly historyDeleteStarted = new DeferredPromise<void>();
	historyDeleteBarrier: Promise<void> | undefined;
	historyDeleteError: Error | undefined;
	historyDeleteErrorBeforePublication = false;
	historyDeleteAcknowledgements: readonly string[] | undefined;

	async deleteAutomation(resource: string, deleteHistory: boolean, sessions: readonly URI[] = [], requestId?: string): Promise<readonly string[]> {
		this.historyDeletes.push({ resource, deleteHistory, sessions: sessions.map(session => session.toString()), ...(requestId ? { requestId } : {}) });
		if (this.historyDeleteError && this.historyDeleteErrorBeforePublication) {
			throw this.historyDeleteError;
		}
		const entry = this._catalog.entries.find(entry => entry.resource === resource);
		const receipt = requestId ? this.historyDeletionReceipts.get(requestId) : undefined;
		if (!entry && receipt) {
			return receipt;
		}
		assert.ok(entry);
		const deleted = this.historyDeleteAcknowledgements ?? (deleteHistory ? sessions.map(session => session.toString()) : []);
		if (deleteHistory && (!this.historyDeleteError || !this.historyDeleteErrorBeforePublication)) {
			this.setAutomation({ ...entry, _meta: withAgentHostAutomationHistoryState(entry._meta, 'deleting') });
			this.historyDeleteStarted.complete();
			await this.historyDeleteBarrier;
			this._catalog = { entries: this._catalog.entries.filter(entry => entry.resource !== resource) };
			this._onDidCatalogChange.fire(this._catalog);
			if (requestId) {
				this.historyDeletionReceipts.set(requestId, deleted);
			}
			if (this.historyDeleteError) {
				throw this.historyDeleteError;
			}
		} else {
			this.setAutomation({ ...entry, _meta: withAgentHostAutomationHistoryState(entry._meta, deleteHistory ? 'deleting' : 'retained') });
			if (this.historyDeleteError) {
				throw this.historyDeleteError;
			}
		}
		return deleted;
	}

	async acknowledgeAutomationDeletion(requestId: string): Promise<void> {
		this.historyDeletionAcknowledgements.push(requestId);
		this.historyDeletionReceipts.delete(requestId);
		this.historyDeletionAcknowledged.complete();
	}

	constructor(catalogAvailable = true, useRealSubscription = false) {
		this._catalogAvailable = catalogAvailable;
		this.initializeResult = observableValue<InitializeResult | undefined>(this, {
			protocolVersion: '1',
			serverSeq: 0,
			snapshots: [],
			automations: { create: {}, runCancellation: {} },
			_meta: getAgentHostExtensionInitializeResultMeta(),
		});
		this._realSubscription = useRealSubscription ? new AutomationCatalogSubscription('test-client', () => { }) : undefined;
		if (catalogAvailable) {
			this._realSubscription?.handleSnapshot(this._catalog, this._serverSeq);
		}
	}

	setFirstAutomationSessionConfig(config: Record<string, unknown>): void {
		const [automation, ...rest] = this._catalog.entries;
		if (!automation) {
			throw new Error('No Automation is available.');
		}
		this._catalog = {
			entries: [{
				...automation,
				definition: {
					...automation.definition,
					session: { ...automation.definition.session, config },
				},
			}, ...rest],
		};
		this._onDidCatalogChange.fire(this._catalog);
	}

	getSubscription(
		kind: StateComponents.AutomationCatalog,
		resource: URI,
		_owner: string,
	): IReference<IAgentSubscription<AutomationState>> {
		assert.strictEqual(kind, StateComponents.AutomationCatalog);
		this.subscribedChannel = resource.toString();
		if (this._realSubscription) {
			return {
				object: this._realSubscription,
				dispose: () => { },
			};
		}
		const connection = this;
		return {
			object: {
				get value() { return connection._catalogError ?? (connection._catalogAvailable ? connection._catalog : undefined); },
				get verifiedValue() { return connection._catalogAvailable ? connection._catalog : undefined; },
				onDidChange: this._onDidCatalogChange.event,
				onDidError: this._onDidCatalogError.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: this._onDidAction.event,
			},
			dispose: () => { },
		};
	}

	setCatalogError(error: Error): void {
		this._catalogError = error;
		this._onDidCatalogError.fire(error);
	}

	setCatalogAvailable(available = true): void {
		this._catalogAvailable = available;
		this._catalogError = undefined;
		this._onDidCatalogChange.fire(this._catalog);
	}

	dispatch(channel: string, action: Parameters<IAgentConnection['dispatch']>[1]): void {
		this.dispatched.push({ channel, action });
		if (action.type === ActionType.AutomationCreateRequested) {
			void this.createRequested.complete();
			if (this.suppressCreatePublication) {
				return;
			}
			const timestamp = new Date().toISOString();
			const operations = [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run];
			const automation = {
				resource: action.resource,
				definition: action.definition,
				runs: [],
				operations,
				createdAt: timestamp,
				modifiedAt: timestamp,
			};
			this._catalog = { entries: [...this._catalog.entries, automation] };
			const envelope: ActionEnvelope = {
				channel: AUTOMATION_CATALOG_URI,
				action: { type: ActionType.AutomationSet, automation },
				serverSeq: ++this._serverSeq,
				origin: undefined,
			};
			if (this._realSubscription) {
				this._realSubscription.receiveEnvelope(envelope);
			} else {
				this._onDidCatalogChange.fire(this._catalog);
				this._onDidAction.fire(envelope);
			}
		} else if (action.type === ActionType.AutomationUpdateRequested) {
			this.beforeUpdate?.();
			void this.updateRequested.complete();
			if (this.updateError) {
				throw this.updateError;
			}
			if (this.suppressUpdatePublication) {
				return;
			}
			const current = this._catalog.entries.find(automation => automation.resource === action.resource);
			if (!current) {
				throw new Error(`Missing Automation: ${action.resource}`);
			}
			const previousCatalog = this._catalog;
			const definition = { ...current.definition, ...action.changes };
			if (isAutomationAfterDateExpired(definition.disableConditions)) {
				definition.enabled = false;
			}
			const operations = [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run];
			const automation = {
				...current,
				definition,
				operations,
				modifiedAt: new Date().toISOString(),
			};
			this._catalog = {
				entries: this._catalog.entries.map(candidate => candidate.resource === automation.resource ? automation : candidate),
			};
			const envelope: ActionEnvelope = {
				channel: AUTOMATION_CATALOG_URI,
				action: { type: ActionType.AutomationSet, automation },
				serverSeq: ++this._serverSeq,
				origin: undefined,
			};
			if (this._realSubscription && this.publishUpdateThroughSnapshot) {
				this._realSubscription.beginSnapshotRefresh();
				this._realSubscription.receiveEnvelope(envelope);
				this._realSubscription.handleSnapshot(previousCatalog, envelope.serverSeq - 1);
			} else if (this._realSubscription) {
				this._realSubscription.receiveEnvelope(envelope);
			} else {
				this._onDidCatalogChange.fire(this._catalog);
				this._onDidAction.fire(envelope);
			}
		} else if (action.type === ActionType.AutomationRemoved) {
			this._catalog = {
				...this._catalog,
				entries: this._catalog.entries.filter(automation => automation.resource !== action.resource),
			};
			this._onDidCatalogChange.fire(this._catalog);
		} else if (action.type === ActionType.AutomationRunCancelRequested) {
			this._catalog = {
				...this._catalog,
				entries: this._catalog.entries.map(automation => ({
					...automation,
					runs: automation.runs.map(run => run.resource === channel ? {
						...run,
						lifecycle: { status: AutomationRunStatus.Cancelled, createdAt: run.lifecycle.createdAt, completedAt: new Date().toISOString() },
					} : run),
				})),
			};
			this._onDidCatalogChange.fire(this._catalog);
		}
	}

	async runAutomation(params: { readonly automation: string }) {
		this.runRequests.push(params.automation);
		const automation = this._catalog.entries.find(candidate => candidate.resource === params.automation);
		if (!automation) {
			throw new Error(`Missing Automation: ${params.automation}`);
		}
		const resource = `ahp-automation-run:/run-${++this._serverSeq}`;
		this.lastRunResource = resource;
		const timestamp = new Date().toISOString();
		const run: AutomationRunSummary = {
			resource,
			automation: automation.resource,
			origin: { kind: AutomationRunOriginKind.Manual },
			lifecycle: this.runPrimarySession === undefined
				? { status: AutomationRunStatus.Pending, createdAt: timestamp }
				: { status: AutomationRunStatus.Running, createdAt: timestamp, startedAt: timestamp },
			primarySession: this.runPrimarySession,
			sessionCount: this.runPrimarySession === undefined ? 0 : 1,
		};
		const updated = { ...automation, runs: [run, ...automation.runs] };
		this._catalog = {
			...this._catalog,
			entries: this._catalog.entries.map(candidate => candidate.resource === updated.resource ? updated : candidate),
		};
		this._onDidCatalogChange.fire(this._catalog);
		await this.runRequested.complete();
		await this.runAdmissionBarrier;
		return { resource };
	}

	setOperations(resource: string, operations: AutomationOperation[]): void {
		const current = this._catalog.entries.find(automation => automation.resource === resource);
		if (!current) {
			throw new Error(`Missing Automation: ${resource}`);
		}
		const automation = { ...current, operations };
		this._catalog = {
			...this._catalog,
			entries: this._catalog.entries.map(candidate => candidate.resource === resource ? automation : candidate),
		};
		this._onDidCatalogChange.fire(this._catalog);
	}

	setAutomation(automation: AutomationEntry): void {
		this._catalog = {
			...this._catalog,
			entries: [
				...this._catalog.entries.filter(candidate => candidate.resource !== automation.resource),
				automation,
			],
		};
		this._onDidCatalogChange.fire(this._catalog);
		this._onDidAction.fire({
			channel: AUTOMATION_CATALOG_URI,
			action: { type: ActionType.AutomationSet, automation },
			serverSeq: ++this._serverSeq,
			origin: undefined,
		});
	}

	rejectUpdate(resource: string): void {
		this._onDidAction.fire({
			channel: AUTOMATION_CATALOG_URI,
			action: { type: ActionType.AutomationUpdateRequested, resource, changes: { enabled: true } },
			serverSeq: ++this._serverSeq,
			origin: undefined,
			rejectionReason: 'Update rejected',
		});
	}

	completeRun(resource: string): void {
		const timestamp = new Date().toISOString();
		this._catalog = {
			...this._catalog,
			entries: this._catalog.entries.map(automation => ({
				...automation,
				runs: automation.runs.map(run => run.resource === resource ? {
					...run,
					lifecycle: {
						status: AutomationRunStatus.Completed,
						createdAt: run.lifecycle.createdAt,
						startedAt: run.lifecycle.status === AutomationRunStatus.Running ? run.lifecycle.startedAt : timestamp,
						completedAt: timestamp,
					},
				} : run),
			})),
		};
		this._onDidCatalogChange.fire(this._catalog);
	}

	dispose(): void {
		this._realSubscription?.dispose();
		this._onDidAction.dispose();
		this._onDidCatalogChange.dispose();
		this._onDidCatalogError.dispose();
	}
}

class TestActiveClientService extends mock<IAgentHostActiveClientService>() {
	readonly customizations = observableValue<readonly ClientPluginCustomization[]>(this, []);
	readonly syncedUris = new ResourceMap<URI>();
	readonly scopes: { sessionType: string; roots: string[]; disposed: boolean }[] = [];
	resolution: Promise<void> = Promise.resolve();

	override getOrigin(syncedUri: URI) {
		for (const [source, synced] of this.syncedUris) {
			if (synced.toString() === syncedUri.toString()) {
				return upcastPartial<ISyncedCustomizationOrigin>({ uri: source });
			}
		}
		return undefined;
	}

	override acquireScope(sessionType: string, roots: readonly URI[]): IAgentCustomizationScope {
		const scope = { sessionType, roots: roots.map(root => root.toString()), disposed: false };
		this.scopes.push(scope);
		return {
			customizations: this.customizations,
			customAgents: constObservable([]),
			tools: constObservable([]),
			isResolved: constObservable(true),
			whenResolved: () => this.resolution,
			getSyncedUri: sourceUri => this.syncedUris.get(sourceUri),
			activeClient: clientId => constObservable({ clientId, customizations: [...this.customizations.get()], tools: [] }),
			dispose: () => scope.disposed = true,
		};
	}
}

suite('AgentHostAutomationStore', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const activeClientService = new class extends mock<IAgentHostActiveClientService>() { }();


	function reconnectable(enabled = true, activeClient: IAgentHostActiveClientService = activeClientService, boundaryMapper?: IAgentHostAutomationBoundaryMapper, agentPluginService?: IAgentPluginService) {
		const storage = disposables.add(new InMemoryStorageService());
		const configuration = new TestConfigurationService({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: enabled });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IAgentHostActiveClientService, activeClient);
		if (agentPluginService) {
			instantiationService.stub(IAgentPluginService, agentPluginService);
		}
		const store = disposables.add(instantiationService.createInstance(ReconnectableAgentHostAutomationStore, 'host', boundaryMapper, undefined));
		return { store, storage, configuration };
	}

	function createOptions(): IAutomationDescriptor {
		return {
			id: 'automation',
			name: 'Review',
			prompt: 'Review changes',
			target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'copilotcli' },
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			enabled: true,
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z',
		};
	}

	function plugin(uri: string, enabled = true): ClientPluginCustomization {
		return {
			type: CustomizationType.Plugin,
			id: uri,
			uri,
			name: 'Test Plugin',
			nonce: 'v1',
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled }],
		};
	}

	for (const { name, resourceUris, toClient } of agentHostConnectionKinds) {
		test(`one-time captured request round-trips through ${name} without losing attachments or metadata`, async () => {
			const { store } = reconnectable(true, activeClientService, {
				toHost: resource => resourceUris.toAgentHost(resource),
				fromHost: resource => resourceUris.fromAgentHost(resource),
				resourceSchemeForProvider: provider => provider,
			});
			const connection = disposables.add(new TestAutomationConnection());
			connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {}, oneTime: {} } }, undefined);
			store.setConnection(connection);
			const file = URI.file('/workspace/file.ts');
			const request: Message = {
				text: 'Captured request',
				origin: { kind: MessageKind.Automation },
				attachments: [
					{ type: MessageAttachmentKind.Resource, label: 'file', uri: toClient(file).toString() },
					{ type: MessageAttachmentKind.Simple, label: 'selection', modelRepresentation: 'immutable selection' },
					{ type: MessageAttachmentKind.EmbeddedResource, label: 'image', data: 'aGVsbG8=', contentType: 'image/png' },
				],
				_meta: { capturedContext: { selection: 'context' } },
			};
			const schedule = { interval: 'once' as const, runAt: '2027-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
			const created = await store.createAutomation({ ...createOptions(), prompt: request.text, request, purpose: 'scheduledChat', schedule });
			const updated = await store.updateAutomation(created.id, { name: 'Renamed' });
			const dispatchCount = connection.dispatched.length;
			const disableConditions = [{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T00:00:00Z' }] as const;
			await assert.rejects(store.createAutomation({ ...createOptions(), schedule, disableConditions }), /One-time automations do not support end dates/);
			await assert.rejects(store.updateAutomation(created.id, { disableConditions }), /One-time automations do not support end dates/);
			assert.strictEqual(connection.dispatched.length, dispatchCount);
			const create = connection.dispatched[0].action;
			assert.ok(create.type === ActionType.AutomationCreateRequested);
			assert.deepStrictEqual({
				supported: store.supportsOneTimeAutomation.get(),
				schedule: updated.schedule,
				purpose: updated.purpose,
				request: updated.request,
				hostAttachment: create.definition.message.attachments?.[0],
			}, {
				supported: true, schedule, purpose: 'scheduledChat', request,
				hostAttachment: { type: MessageAttachmentKind.Resource, label: 'file', uri: file.toString() },
			});
		});
	}

	for (const { name, resourceUris, toClient } of agentHostConnectionKinds) {
		test(`follow-up maps exact advertised opaque conversation identity through ${name}`, async () => {
			const conversation = { sessionResource: URI.parse('client-session:/opaque'), chatResource: URI.parse('client-session:/opaque#second') };
			const backend = { session: URI.parse('vendor-session:/unrelated-owner'), chat: URI.parse('ahp-chat:/arbitrary-conversation') };
			const { store } = reconnectable(true, activeClientService, {
				supportsExistingChatAutomation: true,
				toHost: resource => resourceUris.toAgentHost(resource),
				fromHost: resource => resourceUris.fromAgentHost(resource),
				resourceSchemeForProvider: provider => provider,
				resolveBackendSession: resource => resource.toString() === conversation.sessionResource.toString() ? backend.session : undefined,
				resolveBackendChat: resource => resource.toString() === conversation.chatResource.toString() ? backend.chat : undefined,
				conversationFromHost: (session, chat) => session.toString() === backend.session.toString() && chat.toString() === backend.chat.toString() ? conversation : undefined,
			});
			const connection = disposables.add(new TestAutomationConnection());
			const initializeResult = connection.initializeResult.get()!;
			connection.initializeResult.set({ ...initializeResult, automations: { create: {}, oneTime: {}, customizations: {} }, _meta: { ...initializeResult._meta, [AgentHostScheduledChatExistingConversationCapabilityMetaKey]: true } }, undefined);
			store.setConnection(connection);
			const request: Message = {
				text: 'Review changes', origin: { kind: MessageKind.Automation },
				attachments: [{ type: MessageAttachmentKind.Resource, uri: toClient(URI.file('/workspace/file.ts')).toString(), label: 'file' }],
			};
			const created = await store.createAutomation({
				...createOptions(), conversation, purpose: 'scheduledChat', request,
				sessionTemplate: { modelId: 'old-model', config: { autoApprove: 'all' } },
				schedule: { interval: 'once', runAt: '2027-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			});
			const action = connection.dispatched[0].action;
			assert.ok(action.type === ActionType.AutomationCreateRequested);
			assert.deepStrictEqual({
				supported: store.supportsExistingChatAutomation.get(), projected: created.conversation, template: created.sessionTemplate,
				target: getAgentHostScheduledChat(action.definition)?.conversation, model: action.definition.session.model, config: action.definition.session.config,
				customizations: action.definition.session.customizations, request: created.request,
			}, {
				supported: true, projected: conversation, template: undefined,
				target: { session: backend.session.toString(), chat: backend.chat.toString() },
				model: undefined, config: undefined, customizations: undefined, request,
			});
			const run = 'ahp-automation-run:/followup';
			const queuedAt = '2027-01-01T10:00:01.000Z';
			const delivery = (lifecycle: AutomationRunSummary['lifecycle']) => {
				connection.setAutomation({
					resource: action.resource, definition: action.definition, operations: [AutomationOperation.Remove],
					createdAt: created.createdAt, modifiedAt: created.updatedAt, _meta: withAgentHostOneTimeRun(undefined, run),
					runs: [{
						resource: run, automation: action.resource, origin: { kind: AutomationRunOriginKind.Manual }, sessionCount: 0,
						lifecycle,
					}],
				});
				const automation = store.getAutomation(created.id);
				return { dispatchedAt: automation?.oneTimeDispatchedAt, rejectedAt: automation?.oneTimeDispatchRejectedAt };
			};
			assert.deepStrictEqual([
				delivery({ status: AutomationRunStatus.Completed, createdAt: created.createdAt, startedAt: queuedAt, completedAt: queuedAt }),
				delivery({ status: AutomationRunStatus.Failed, createdAt: created.createdAt, startedAt: queuedAt, completedAt: queuedAt, error: { errorType: 'targetUnavailable', message: 'Target deleted' } }),
			], [
				{ dispatchedAt: queuedAt, rejectedAt: undefined },
				{ dispatchedAt: undefined, rejectedAt: undefined },
			]);
		});
	}

	test('follow-up requires both an eligible local provider and explicit host capability', async () => {
		for (const eligible of [false, true]) {
			const { store } = reconnectable(true, activeClientService, {
				supportsExistingChatAutomation: eligible,
				toHost: resource => resource, fromHost: resource => resource, resourceSchemeForProvider: provider => provider,
			});
			const connection = disposables.add(new TestAutomationConnection());
			const initializeResult = connection.initializeResult.get()!;
			connection.initializeResult.set({
				...initializeResult,
				automations: { create: {}, oneTime: {} },
				_meta: { ...initializeResult._meta, ...(!eligible ? { [AgentHostScheduledChatExistingConversationCapabilityMetaKey]: true } : {}) },
			}, undefined);
			store.setConnection(connection);
			await assert.rejects(store.createAutomation({
				...createOptions(), purpose: 'scheduledChat',
				conversation: { sessionResource: URI.parse('client:/session'), chatResource: URI.parse('client:/session#peer') },
				schedule: { interval: 'once', runAt: '2027-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			}), /does not support scheduling/);
			assert.deepStrictEqual({ supported: store.supportsExistingChatAutomation.get(), dispatches: connection.dispatched.length }, { supported: false, dispatches: 0 });
		}
	});
	test('one-time delivery state is derived from the run', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {}, oneTime: {} } }, undefined);
		const { store } = reconnectable();
		store.setConnection(connection);
		const created = await store.createAutomation({
			...createOptions(), purpose: 'scheduledChat',
			schedule: { ...createOptions().schedule, interval: 'once', runAt: '2027-01-01T10:00:00.000Z' },
		});
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		const run = 'ahp-automation-run:/once';
		const at = '2027-01-01T10:00:01.000Z';
		const project = (lifecycle: AutomationRunSummary['lifecycle'], primarySession?: string) => {
			connection.setAutomation({
				resource: create.resource, definition: create.definition, operations: [AutomationOperation.Remove], _meta: withAgentHostOneTimeRun(undefined, run),
				createdAt: created.createdAt, modifiedAt: created.updatedAt,
				runs: [{ resource: run, automation: create.resource, origin: { kind: AutomationRunOriginKind.Manual }, lifecycle, sessionCount: primarySession ? 1 : 0, ...(primarySession ? { primarySession } : {}) }],
			});
			const descriptor = store.getAutomation(created.id)!;
			return { run: descriptor.oneTimeRunId === store.runs.get()[0]?.id, dispatchedAt: descriptor.oneTimeDispatchedAt, rejectedAt: descriptor.oneTimeDispatchRejectedAt };
		};
		const error = { errorType: 'failed', message: 'Failed' };
		assert.deepStrictEqual([
			project({ status: AutomationRunStatus.Running, createdAt: at, startedAt: at }),
			project({ status: AutomationRunStatus.Running, createdAt: at, startedAt: at }, 'ahp-session:/once'),
			project({ status: AutomationRunStatus.Cancelled, createdAt: at, startedAt: at, completedAt: at }, 'ahp-session:/once'),
			project({ status: AutomationRunStatus.Cancelled, createdAt: at, startedAt: at, completedAt: at }),
			project({ status: AutomationRunStatus.Failed, createdAt: at, startedAt: at, completedAt: at, error }),
			project({ status: AutomationRunStatus.Failed, createdAt: at, startedAt: at, completedAt: at, error }, 'ahp-session:/once'),
		], [
			{ run: true, dispatchedAt: undefined, rejectedAt: undefined },
			{ run: true, dispatchedAt: at, rejectedAt: undefined },
			{ run: true, dispatchedAt: at, rejectedAt: undefined },
			{ run: true, dispatchedAt: undefined, rejectedAt: undefined },
			{ run: true, dispatchedAt: undefined, rejectedAt: at },
			{ run: true, dispatchedAt: undefined, rejectedAt: undefined },
		]);
	});

	test('one-time scheduling requires an explicit capability and rejects client-dependent attachments', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const options = { ...createOptions(), schedule: { ...createOptions().schedule, interval: 'once' as const, runAt: '2027-01-01T10:00:00.000Z' } };
		await assert.rejects(store.createAutomation(options), /does not support one-time/);
		connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {}, oneTime: {} } }, undefined);
		await assert.rejects(store.createAutomation({
			...options,
			request: { text: options.prompt, origin: { kind: MessageKind.Automation }, attachments: [{ type: MessageAttachmentKind.Resource, label: 'unsaved', uri: 'untitled:/buffer' }] },
		}), /cannot be saved/);
		assert.deepStrictEqual(connection.dispatched, []);
	});

	test('one-time creation retries use the same host identity and project the handoff receipt', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {}, oneTime: {} } }, undefined);
		const first = reconnectable().store;
		first.setConnection(connection);
		const creationId = 'c70b090b-6474-4081-a4b8-a7eb09e7054e';
		const allocated: { id: string; dispatched: number }[] = [];
		const options = {
			...createOptions(), creationId, purpose: 'scheduledChat' as const,
			onWillCreate: (id: string) => allocated.push({ id, dispatched: connection.dispatched.length }),
			schedule: { ...createOptions().schedule, interval: 'once' as const, runAt: '2027-01-01T10:00:00.000Z' },
		};
		const created = await first.createAutomation(options);
		first.dispose();
		const second = reconnectable().store;
		second.setConnection(connection);
		const retry = await second.createAutomation(options);
		assert.deepStrictEqual({ id: retry.id, receipt: retry.creationId, allocated, resources: connection.dispatched.map(entry => entry.action.type === ActionType.AutomationCreateRequested ? entry.action.resource : undefined) },
			{ id: created.id, receipt: creationId, allocated: [{ id: created.id, dispatched: 0 }, { id: created.id, dispatched: 1 }], resources: [`ahp-automation:/scheduled-chat-${creationId}`, `ahp-automation:/scheduled-chat-${creationId}`] });
	});

	function customizationConnection() {
		const connection = disposables.add(new TestAutomationConnection());
		connection.initializeResult.set({
			...connection.initializeResult.get()!,
			automations: { create: {}, customizations: {} },
		}, undefined);
		return connection;
	}

	test('customization choices include enabled plugins in scope order, selected for creation', async () => {
		const activeClient = new TestActiveClientService();
		const enabled = { ...plugin('virtual://client/plugins/enabled'), version: '1.2.3' };
		const unnamed = { ...plugin('virtual://client/plugins/unnamed'), name: '' };
		const bundle = { ...plugin('vscode-synced-customization:/bundle'), name: 'VS Code Synced Data' };
		activeClient.customizations.set([enabled, plugin('virtual://client/plugins/disabled', false), unnamed, bundle], undefined);
		const { store } = reconnectable(true, activeClient);
		store.setConnection(customizationConnection());
		assert.deepStrictEqual({
			choices: await store.getCustomizationChoices(createOptions().target, undefined, CancellationToken.None),
			scopes: activeClient.scopes,
		}, {
			choices: [
				{ id: enabled.id, label: 'Test Plugin', description: 'Version 1.2.3', selected: true, outdated: false },
				{ id: unnamed.id, label: 'unnamed', description: undefined, selected: true, outdated: false },
				{ id: bundle.id, label: 'VS Code Customizations', description: 'Customizations synced from VS Code.', selected: true, outdated: false },
			],
			scopes: [{ sessionType: 'copilotcli', roots: [], disposed: true }],
		});
	});

	test('editing customization choices reflects saved selection, changed refs and saved-only plugins', async () => {
		const activeClient = new TestActiveClientService();
		const saved = plugin('virtual://client/plugins/saved');
		const moved = plugin('virtual://client/plugins/moved');
		const missing = plugin('virtual://other-client/plugins/missing');
		activeClient.customizations.set([saved, moved, missing], undefined);
		const { store } = reconnectable(true, activeClient);
		store.setConnection(customizationConnection());
		const automation = await store.createAutomation(createOptions());
		const added = plugin('virtual://client/plugins/added');
		activeClient.customizations.set([{ ...saved, nonce: 'v2' }, { ...moved, uri: 'virtual://client/plugins/new-location' }, added], undefined);
		const choices = await store.getCustomizationChoices(automation.target, automation.id, CancellationToken.None);
		const retargeted = await store.getCustomizationChoices({ ...automation.target, sessionTypeId: 'claude' }, automation.id, CancellationToken.None);
		assert.deepStrictEqual({ choices, retargeted: retargeted?.map(({ id, selected, outdated }) => ({ id, selected, outdated })) }, {
			choices: [
				{ id: saved.id, label: 'Test Plugin', description: undefined, selected: true, outdated: true },
				{ id: moved.id, label: 'Test Plugin', description: undefined, selected: true, outdated: true },
				{ id: added.id, label: 'Test Plugin', description: undefined, selected: false, outdated: false },
				{ id: missing.id, label: 'Test Plugin', description: 'Not available locally. The saved copy is kept.', selected: true, outdated: false },
			],
			retargeted: [saved, moved, added, missing].map(plugin => ({ id: plugin.id, selected: true, outdated: false })),
		});
	});

	test('rebinding the bound connection keeps its catalogue subscription', () => {
		class CountingConnection extends TestAutomationConnection {
			subscriptions = 0;
			override getSubscription(...args: Parameters<TestAutomationConnection['getSubscription']>) {
				this.subscriptions++;
				return super.getSubscription(...args);
			}
		}
		const { store } = reconnectable();
		const connection = disposables.add(new CountingConnection());
		store.setConnection(connection);
		store.setConnection(connection);
		const rebound = connection.subscriptions;
		store.clearConnection();
		store.setConnection(connection);
		assert.deepStrictEqual({ rebound, reconnected: connection.subscriptions }, { rebound: 1, reconnected: 2 });
	});

	test('customization choices are unsupported without the capability or a connection', async () => {
		const activeClient = new TestActiveClientService();
		const { store } = reconnectable(true, activeClient);
		const disconnected = await store.getCustomizationChoices(createOptions().target, undefined, CancellationToken.None);
		store.setConnection(disposables.add(new TestAutomationConnection()));
		assert.deepStrictEqual({
			disconnected,
			unsupported: await store.getCustomizationChoices(createOptions().target, undefined, CancellationToken.None),
			scopes: activeClient.scopes,
		}, { disconnected: undefined, unsupported: undefined, scopes: [] });
	});

	test('changing workspace isolation selects every enabled customization without marking it outdated', async () => {
		const activeClient = new TestActiveClientService();
		const saved = plugin('virtual://client/plugins/saved');
		const added = plugin('virtual://client/plugins/added');
		activeClient.customizations.set([saved], undefined);
		const { store } = reconnectable(true, activeClient);
		store.setConnection(customizationConnection());
		const target = {
			kind: 'workspace', providerId: 'host', sessionTypeId: 'copilotcli',
			folderUri: URI.file('/workspace'), isolation: { kind: 'default' },
		} as const;
		const automation = await store.createAutomation({ ...createOptions(), target });
		activeClient.customizations.set([{ ...saved, nonce: 'v2' }, added], undefined);
		assert.deepStrictEqual(await store.getCustomizationChoices({ ...target, isolation: { kind: 'folder' } }, automation.id, CancellationToken.None), [
			{ id: saved.id, label: 'Test Plugin', description: undefined, selected: true, outdated: false },
			{ id: added.id, label: 'Test Plugin', description: undefined, selected: true, outdated: false },
		]);
	});

	test('customization choice cancellation and resolution failures dispose the scope', async () => {
		for (const failure of ['cancelled', 'resolution'] as const) {
			const activeClient = new TestActiveClientService();
			const { store } = reconnectable(true, activeClient);
			store.setConnection(customizationConnection());
			const tokenSource = disposables.add(new CancellationTokenSource());
			const resolution = new DeferredPromise<void>();
			activeClient.resolution = failure === 'resolution' ? Promise.reject(new Error('Resolution failed')) : resolution.p;
			const pending = store.getCustomizationChoices(createOptions().target, undefined, tokenSource.token);
			if (failure === 'cancelled') {
				tokenSource.cancel();
			}
			await assert.rejects(pending, failure === 'resolution' ? /Resolution failed/ : /Canceled/);
			assert.deepStrictEqual(activeClient.scopes, [{ sessionType: 'copilotcli', roots: [], disposed: true }]);
			await resolution.complete();
		}
	});

	test('creation filters customization ids in scope order and ignores disabled and unknown ids', async () => {
		const activeClient = new TestActiveClientService();
		const first = plugin('virtual://client/plugins/first');
		const second = plugin('virtual://client/plugins/second');
		const disabled = plugin('virtual://client/plugins/disabled', false);
		activeClient.customizations.set([first, second, disabled], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		await store.createAutomation({ ...createOptions(), customizationIds: [second.id, 'unknown', disabled.id, first.id] });
		await store.createAutomation({ ...createOptions(), customizationIds: [second.id] });
		assert.deepStrictEqual(connection.dispatched.map(({ action }) => {
			assert.ok(action.type === ActionType.AutomationCreateRequested);
			return action.definition.session.customizations;
		}), [[first, second], [second]]);
	});

	test('customization choices mark organization-required plugins as required and retain them even when unselected', async () => {
		const activeClient = new TestActiveClientService();
		const optional = plugin('virtual://client/plugins/optional');
		const orgRequiredMeta = { ...plugin('virtual://client/plugins/required-meta'), _meta: { policyRequired: true } };
		const orgRequiredPolicy = plugin('virtual://client/plugins/required-policy');
		activeClient.customizations.set([optional, orgRequiredMeta, orgRequiredPolicy], undefined);

		const fakeAgentPluginService = new class extends mock<IAgentPluginService>() {
			override plugins = constObservable<readonly IAgentPlugin[]>([
				{
					label: 'Required Policy Plugin',
					uri: URI.parse(orgRequiredPolicy.uri),
					policyEnablement: constObservable(true),
				} as unknown as IAgentPlugin,
			]);
		}();

		const { store } = reconnectable(true, activeClient, undefined, fakeAgentPluginService);
		const connection = customizationConnection();
		store.setConnection(connection);

		const choices = await store.getCustomizationChoices(createOptions().target, undefined, CancellationToken.None);
		assert.deepStrictEqual(choices, [
			{ id: optional.id, label: 'Test Plugin', description: undefined, selected: true, outdated: false },
			{ id: orgRequiredMeta.id, label: 'Test Plugin', description: undefined, selected: true, outdated: false, required: true },
			{ id: orgRequiredPolicy.id, label: 'Test Plugin', description: undefined, selected: true, outdated: false, required: true },
		]);

		// When creating with customizationIds that only includes the optional plugin, both required plugins are still retained!
		await store.createAutomation({ ...createOptions(), customizationIds: [optional.id] });
		const action = connection.dispatched[0].action;
		assert.ok(action.type === ActionType.AutomationCreateRequested);
		assert.deepStrictEqual(action.definition.session.customizations, [optional, orgRequiredMeta, orgRequiredPolicy]);

		// When updating with an empty customizationIds array, both required plugins are still retained!
		const automation = await store.createAutomation(createOptions());
		await store.updateAutomation(automation.id, { customizationIds: [] });
		const updateAction = connection.dispatched[2].action;
		assert.ok(updateAction.type === ActionType.AutomationUpdateRequested);
		assert.deepStrictEqual(updateAction.changes.session?.customizations, [orgRequiredMeta, orgRequiredPolicy]);
	});

	test('updating customization ids refreshes current refs and keeps saved-only refs verbatim', async () => {
		const activeClient = new TestActiveClientService();
		const saved = plugin('virtual://client/plugins/saved');
		const missing = plugin('virtual://other-client/plugins/missing');
		activeClient.customizations.set([saved, missing], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const refreshed = { ...saved, nonce: 'v2' };
		activeClient.customizations.set([refreshed, plugin('virtual://client/plugins/unselected')], undefined);
		await store.updateAutomation(automation.id, { customizationIds: [missing.id, saved.id, 'unknown'] });
		const update = connection.dispatched[1].action;
		assert.ok(update.type === ActionType.AutomationUpdateRequested);
		assert.deepStrictEqual({
			customizations: update.changes.session?.customizations,
			savedRefReused: update.changes.session?.customizations?.[1] === missing,
			scopes: activeClient.scopes,
		}, {
			customizations: [refreshed, missing],
			savedRefReused: true,
			scopes: [
				{ sessionType: 'copilotcli', roots: [], disposed: true },
				{ sessionType: 'copilotcli', roots: [], disposed: true },
			],
		});
	});

	test('empty customization selection clears captured refs on creation and guarded update', async () => {
		const activeClient = new TestActiveClientService();
		activeClient.customizations.set([plugin('virtual://client/plugins/saved')], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		await store.createAutomation({ ...createOptions(), customizationIds: [] });
		const automation = await store.createAutomation(createOptions());
		await store.updateAutomationIfUnchanged(automation.id, { customizationIds: [] }, automation);
		assert.deepStrictEqual(connection.dispatched.map(({ action }) => {
			assert.ok(action.type === ActionType.AutomationCreateRequested || action.type === ActionType.AutomationUpdateRequested);
			return action.type === ActionType.AutomationCreateRequested ? action.definition.session.customizations : action.changes.session?.customizations;
		}), [[], activeClient.customizations.get(), []]);
	});

	test('customization-only updates hold the scope until the refreshed refs are published', async () => {
		const activeClient = new TestActiveClientService();
		const saved = plugin('virtual://client/plugins/saved');
		activeClient.customizations.set([saved], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const refreshed = { ...saved, nonce: 'v2' };
		activeClient.customizations.set([refreshed], undefined);
		connection.suppressUpdatePublication = true;
		const pending = store.updateAutomation(automation.id, { customizationIds: [saved.id] });
		await connection.updateRequested.p;
		await timeout(0);
		const duringDispatch = activeClient.scopes[1].disposed;
		const create = connection.dispatched[0].action;
		const update = connection.dispatched[1].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested && update.type === ActionType.AutomationUpdateRequested);
		connection.setAutomation({
			resource: create.resource, definition: { ...create.definition, ...update.changes }, runs: [],
			operations: [AutomationOperation.Update], createdAt: automation.createdAt, modifiedAt: automation.updatedAt,
		});
		await pending;
		assert.deepStrictEqual({ duringDispatch, afterResponse: activeClient.scopes[1].disposed }, { duringDispatch: false, afterResponse: true });
	});

	test('unchanged selections wait for a host response even when the catalogue changes during scope resolution', async () => {
		const activeClient = new TestActiveClientService();
		const saved = plugin('virtual://client/plugins/saved');
		activeClient.customizations.set([saved], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		const resolution = new DeferredPromise<void>();
		activeClient.resolution = resolution.p;
		connection.suppressUpdatePublication = true;
		const pending = store.updateAutomation(automation.id, { customizationIds: [saved.id] });
		const entry = {
			resource: create.resource, definition: create.definition, runs: [],
			operations: [AutomationOperation.Update], createdAt: automation.createdAt, modifiedAt: automation.updatedAt,
		};
		connection.setAutomation(entry);
		await resolution.complete();
		await connection.updateRequested.p;
		await timeout(0);
		const duringDispatch = activeClient.scopes[1].disposed;
		const update = connection.dispatched[1].action;
		assert.ok(update.type === ActionType.AutomationUpdateRequested);
		connection.setAutomation({ ...entry, definition: { ...create.definition, ...update.changes } });
		await pending;
		assert.deepStrictEqual({ duringDispatch, afterResponse: activeClient.scopes[1].disposed }, { duringDispatch: false, afterResponse: true });
	});

	test('hosts without customization support ignore explicit selections', async () => {
		const activeClient = new TestActiveClientService();
		activeClient.customizations.set([plugin('virtual://client/plugins/saved')], undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const automation = await store.createAutomation({ ...createOptions(), customizationIds: [] });
		await store.updateAutomation(automation.id, { customizationIds: [] });
		assert.deepStrictEqual({
			customizations: connection.dispatched.map(({ action }) => {
				assert.ok(action.type === ActionType.AutomationCreateRequested || action.type === ActionType.AutomationUpdateRequested);
				return action.type === ActionType.AutomationCreateRequested ? action.definition.session.customizations : action.changes.session?.customizations;
			}),
			scopes: activeClient.scopes,
		}, { customizations: [undefined, undefined], scopes: [] });
	});

	test('customization selection remaps bundled agents only when their bundle is selected', async () => {
		const activeClient = new TestActiveClientService();
		const source = URI.file('/user/prompts/review.agent.md');
		const bundle = plugin('vscode-synced-customization:/bundle');
		const bundledAgent = URI.joinPath(URI.parse(bundle.uri), 'agents', 'review.agent.md');
		activeClient.customizations.set([bundle], undefined);
		activeClient.syncedUris.set(source, bundledAgent);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automations: IAutomationDescriptor[] = [];
		for (const customizationIds of [[bundle.id], []]) {
			automations.push(await store.createAutomation({ ...createOptions(), sessionTemplate: { agent: { uri: source.toString() } }, customizationIds }));
		}
		const refreshed = { ...bundle, uri: 'vscode-synced-customization:/refreshed', nonce: 'v2' };
		const refreshedAgent = URI.joinPath(URI.parse(refreshed.uri), 'agents', 'review.agent.md');
		activeClient.customizations.set([refreshed], undefined);
		activeClient.syncedUris.set(source, refreshedAgent);
		await store.updateAutomation(automations[0].id, { customizationIds: [bundle.id] });
		assert.deepStrictEqual(connection.dispatched.map(({ action }) => {
			assert.ok(action.type === ActionType.AutomationCreateRequested || action.type === ActionType.AutomationUpdateRequested);
			const session = action.type === ActionType.AutomationCreateRequested ? action.definition.session : action.changes.session!;
			return { agent: session.agent, customizations: session.customizations };
		}), [
			{ agent: { uri: bundledAgent.toString() }, customizations: [bundle] },
			{ agent: { uri: source.toString() }, customizations: [] },
			{ agent: { uri: refreshedAgent.toString() }, customizations: [refreshed] },
		]);
	});

	test('captures enabled customizations only with negotiated capability', async () => {
		const enabled = plugin('virtual://client/plugins/enabled');
		const inherited = { ...plugin('virtual://client/plugins/inherited'), enablement: undefined };
		for (const advertised of [true, false]) {
			const activeClient = new TestActiveClientService();
			activeClient.customizations.set([enabled, plugin('virtual://client/plugins/disabled', false), inherited], undefined);
			const { store } = reconnectable(true, activeClient);
			const connection = customizationConnection();
			if (!advertised) {
				connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {} } }, undefined);
			}
			store.setConnection(connection);
			const automation = await store.createAutomation({
				...createOptions(),
				sessionTemplate: { agent: { uri: 'file:///agents/not-bundled.agent.md' } },
			});
			const create = connection.dispatched[0].action;
			assert.ok(create.type === ActionType.AutomationCreateRequested);
			// A reconnected older host must not receive even previously saved entries.
			connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: { create: {} } }, undefined);
			await store.updateAutomation(automation.id, { name: 'Renamed' });
			const update = connection.dispatched[1].action;
			assert.ok(update.type === ActionType.AutomationUpdateRequested);
			assert.deepStrictEqual({
				hasCustomizations: Object.hasOwn(create.definition.session, 'customizations'),
				customizations: create.definition.session.customizations,
				agent: create.definition.session.agent,
				scopes: activeClient.scopes,
				updateHasCustomizations: Object.hasOwn(update.changes.session!, 'customizations'),
			}, {
				hasCustomizations: advertised,
				customizations: advertised ? [enabled, inherited] : undefined,
				agent: { uri: 'file:///agents/not-bundled.agent.md' },
				scopes: advertised ? [{ sessionType: 'copilotcli', roots: [], disposed: true }] : [],
				updateHasCustomizations: false,
			});
		}
	});

	test('ordinary edits preserve captured customizations verbatim without acquiring a scope', async () => {
		const saved = [plugin('virtual://another-client/plugins/saved')];
		const activeClient = new TestActiveClientService();
		activeClient.customizations.set(saved, undefined);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const target = {
			kind: 'workspace', providerId: 'host', sessionTypeId: 'copilotcli',
			folderUri: URI.file('/workspace'), isolation: { kind: 'default' },
		} as const;
		const automation = await store.createAutomation({ ...createOptions(), target });
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		activeClient.customizations.set([plugin('virtual://client/plugins/new')], undefined);
		await store.updateAutomation(automation.id, {
			name: 'Renamed', prompt: 'New prompt', enabled: false,
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
			target: { ...target, folderUri: URI.parse(target.folderUri.toString()), isolation: { kind: 'folder' } },
			sessionTemplate: { modelId: 'new-model', config: { mode: 'autopilot' } },
		});
		await store.updateAutomation(automation.id, { sessionTemplate: null });
		const updates = connection.dispatched.slice(1).map(({ action }) => {
			assert.ok(action.type === ActionType.AutomationUpdateRequested);
			return {
				customizations: action.changes.session?.customizations,
				sameEntries: action.changes.session?.customizations === create.definition.session.customizations,
			};
		});
		assert.deepStrictEqual({ updates, scopes: activeClient.scopes }, {
			updates: [{ customizations: saved, sameEntries: true }, { customizations: saved, sameEntries: true }],
			scopes: [{ sessionType: 'copilotcli', roots: ['file:///workspace'], disposed: true }],
		});
	});

	test('retargeting recaptures for the mapped harness and client workspace roots', async () => {
		const activeClient = new TestActiveClientService();
		const { store } = reconnectable(true, activeClient, {
			toHost: uri => uri.with({ scheme: 'file', authority: '' }),
			fromHost: uri => uri.with({ scheme: 'vscode-remote', authority: 'test-host' }),
			resourceSchemeForProvider: provider => `remote-${provider}`,
			providerForResourceScheme: scheme => scheme.startsWith('remote-') ? scheme.slice('remote-'.length) : undefined,
		});
		const connection = customizationConnection();
		store.setConnection(connection);
		const first = plugin('virtual://client/plugins/first');
		const second = plugin('virtual://client/plugins/second');
		activeClient.customizations.set([first], undefined);
		let automation = await store.createAutomation({
			...createOptions(),
			target: {
				kind: 'workspace', providerId: 'host',
				folderUri: URI.parse('vscode-remote://test-host/workspace/one'), isolation: { kind: 'default' },
			},
			modelId: 'remote-copilotcli:model',
		});
		activeClient.customizations.set([second], undefined);
		automation = await store.updateAutomation(automation.id, {
			target: {
				kind: 'workspace', providerId: 'host', sessionTypeId: 'copilotcli',
				folderUri: URI.parse('vscode-remote://test-host/workspace/two'), isolation: { kind: 'default' },
			},
		});
		activeClient.customizations.set([], undefined);
		automation = await store.updateAutomation(automation.id, {
			target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'copilotcli' },
		});
		activeClient.customizations.set([first], undefined);
		await store.updateAutomation(automation.id, {
			target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'claude' },
		});
		const sessions = connection.dispatched.map(({ action }) => {
			assert.ok(action.type === ActionType.AutomationCreateRequested || action.type === ActionType.AutomationUpdateRequested);
			const session = action.type === ActionType.AutomationCreateRequested ? action.definition.session : action.changes.session!;
			return { customizations: session.customizations, workingDirectories: session.workingDirectories };
		});
		assert.deepStrictEqual({ sessions, scopes: activeClient.scopes }, {
			sessions: [
				{ customizations: [first], workingDirectories: ['file:///workspace/one'] },
				{ customizations: [second], workingDirectories: ['file:///workspace/two'] },
				{ customizations: [], workingDirectories: undefined },
				{ customizations: [first], workingDirectories: undefined },
			],
			scopes: [
				{ sessionType: 'remote-copilotcli', roots: ['vscode-remote://test-host/workspace/one'], disposed: true },
				{ sessionType: 'remote-copilotcli', roots: ['vscode-remote://test-host/workspace/two'], disposed: true },
				{ sessionType: 'remote-copilotcli', roots: [], disposed: true },
				{ sessionType: 'remote-claude', roots: [], disposed: true },
			],
		});
	});

	test('waits for customization resolution and holds the scope until the host responds', async () => {
		const activeClient = new TestActiveClientService();
		const resolution = new DeferredPromise<void>();
		activeClient.resolution = resolution.p;
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		connection.suppressCreatePublication = true;
		store.setConnection(connection);
		const pending = store.createAutomation(createOptions());
		const beforeResolution = { dispatched: connection.dispatched.length, disposed: activeClient.scopes[0].disposed };
		const enabled = plugin('virtual://client/plugins/resolved');
		activeClient.customizations.set([enabled], undefined);
		await resolution.complete();
		await connection.createRequested.p;
		const duringDispatch = { dispatched: connection.dispatched.length, disposed: activeClient.scopes[0].disposed };
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		connection.setAutomation({
			resource: create.resource, definition: create.definition, runs: [],
			operations: [AutomationOperation.Update], createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z',
		});
		await pending;
		assert.deepStrictEqual({
			beforeResolution, duringDispatch,
			afterResponse: activeClient.scopes[0].disposed,
			customizations: create.definition.session.customizations,
		}, {
			beforeResolution: { dispatched: 0, disposed: false },
			duringDispatch: { dispatched: 1, disposed: false },
			afterResponse: true,
			customizations: [enabled],
		});
	});

	test('releases customization scopes when resolution or a mutation guard rejects', async () => {
		for (const failure of ['resolution', 'guard'] as const) {
			const activeClient = new TestActiveClientService();
			const { store } = reconnectable(true, activeClient);
			const connection = customizationConnection();
			store.setConnection(connection);
			if (failure === 'resolution') {
				activeClient.resolution = Promise.reject(new Error('Resolution failed'));
			}
			await assert.rejects(store.createAutomation(createOptions(), () => { throw new Error('Guard failed'); }), /failed/);
			assert.deepStrictEqual({ disposed: activeClient.scopes[0].disposed, dispatched: connection.dispatched }, { disposed: true, dispatched: [] });
		}
	});

	test('retargeting keeps a bundled agent by mapping it into the new target bundle', async () => {
		const activeClient = new TestActiveClientService();
		const source = URI.file('/user/prompts/review.agent.md');
		const first = plugin('vscode-synced-customization:/scope-one');
		const second = plugin('vscode-synced-customization:/scope-two');
		activeClient.customizations.set([first], undefined);
		activeClient.syncedUris.set(source, URI.joinPath(URI.parse(first.uri), 'agents', 'review.agent.md'));
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automation = await store.createAutomation({ ...createOptions(), sessionTemplate: { agent: { uri: source.toString() } } });
		// The new scope bundles the same source; the store only knows the previous bundle's URI.
		activeClient.customizations.set([second], undefined);
		activeClient.syncedUris.set(source, URI.joinPath(URI.parse(second.uri), 'agents', 'review.agent.md'));
		await store.updateAutomation(automation.id, {
			target: { kind: 'workspace', providerId: 'host', sessionTypeId: 'copilotcli', folderUri: URI.file('/workspace'), isolation: { kind: 'default' } },
		});
		const update = connection.dispatched[1].action;
		assert.ok(update.type === ActionType.AutomationUpdateRequested);
		assert.deepStrictEqual({ agent: update.changes.session?.agent, customizations: update.changes.session?.customizations }, {
			agent: { uri: 'vscode-synced-customization:/scope-two/agents/review.agent.md' },
			customizations: [second],
		});
	});

	test('rewrites a selected source agent to its bundled URI when capturing', async () => {
		const activeClient = new TestActiveClientService();
		const source = URI.file('/extensions/review.agent.md');
		const bundle = plugin('vscode-synced-customization:/automation-scope');
		const bundledAgent = URI.joinPath(URI.parse(bundle.uri), 'agents', 'review.agent.md');
		activeClient.customizations.set([bundle], undefined);
		activeClient.syncedUris.set(source, bundledAgent);
		const { store } = reconnectable(true, activeClient);
		const connection = customizationConnection();
		store.setConnection(connection);
		const automation = await store.createAutomation({
			...createOptions(), sessionTemplate: { agent: { uri: source.toString() } },
		});
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		// Stale origins must not select an agent in a plugin that is no longer sent.
		activeClient.customizations.set([], undefined);
		await store.updateAutomation(automation.id, {
			target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'claude' },
			sessionTemplate: { agent: { uri: source.toString() } },
		});
		const update = connection.dispatched[1].action;
		assert.ok(update.type === ActionType.AutomationUpdateRequested);
		assert.deepStrictEqual({
			create: { agent: create.definition.session.agent, customizations: create.definition.session.customizations },
			update: { agent: update.changes.session?.agent, customizations: update.changes.session?.customizations },
		}, {
			create: { agent: { uri: 'vscode-synced-customization:/automation-scope/agents/review.agent.md' }, customizations: [bundle] },
			update: { agent: { uri: source.toString() }, customizations: [] },
		});
	});

	test('disconnected, initializing, unsupported and disabled hosts never use browser ledgers', async () => {
		const reasons = {
			disconnected: 'The Agent Host is disconnected. Reconnect to the host and try again.',
			initializing: 'The Agent Host is still connecting. Wait for the connection to finish, then try again.',
			unsupported: 'This Agent Host does not support automations. Update the host or use an Agent Host with Automation support.',
			disabled: 'Automations are disabled. Enable the chat.automations.enabled setting and try again.',
		};
		for (const state of ['disconnected', 'initializing', 'unsupported', 'disabled'] as const) {
			const { store, storage } = reconnectable(state !== 'disabled');
			const legacy = JSON.stringify({ schemaVersion: 4, automations: [createOptions()], runs: [] });
			storage.store('chat.automations.ledger', legacy, StorageScope.APPLICATION, StorageTarget.MACHINE);
			storage.store('chat.automations.provider.host.ledger', legacy, StorageScope.APPLICATION, StorageTarget.MACHINE);
			const connection = disposables.add(new TestAutomationConnection());
			if (state === 'initializing') {
				connection.initializeResult.set(undefined, undefined);
			} else if (state === 'unsupported') {
				connection.initializeResult.set({ protocolVersion: '1', serverSeq: 0, snapshots: [] }, undefined);
			}
			if (state !== 'disconnected') {
				store.setConnection(connection);
			}
			assert.throws(() => store.createAutomation(createOptions()), AutomationUnavailableError);
			assert.throws(() => store.updateAutomation('automation', { enabled: true }), AutomationUnavailableError);
			assert.throws(() => store.deleteAutomation('automation'), AutomationUnavailableError);
			assert.throws(() => store.runAutomation('automation'), AutomationUnavailableError);
			assert.deepStrictEqual({
				state: store.catalogueState.get(),
				enabled: store.enabled.get(),
				reason: store.unavailableReason.get(),
				reasonCode: store.unavailableReasonCode.get(),
				canCreate: store.canCreateAutomation.get(),
				canRun: store.canRunAutomation('automation'),
				automations: store.automations.get(),
				runs: store.runs.get(),
				actions: connection.dispatched,
				requests: connection.runRequests,
				legacy: storage.get('chat.automations.ledger', StorageScope.APPLICATION),
				providerLegacy: storage.get('chat.automations.provider.host.ledger', StorageScope.APPLICATION),
			}, {
				state: state === 'initializing' ? 'loading' : 'unavailable',
				// Only hosts without Automations leave the aggregate; the others still explain their unavailability.
				enabled: state !== 'unsupported',
				reason: reasons[state],
				reasonCode: state,
				canCreate: false, canRun: false, automations: [], runs: [], actions: [], requests: [], legacy, providerLegacy: legacy,
			});
		}
	});

	test('capability resolution and disconnect publish accurate availability without any activation dispatch', () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		connection.initializeResult.set(undefined, undefined);
		const states: AutomationCatalogueState[] = [];
		disposables.add(autorun(reader => states.push(store.catalogueState.read(reader))));
		store.setConnection(connection);
		connection.initializeResult.set({ protocolVersion: '1', serverSeq: 0, snapshots: [] }, undefined);
		connection.initializeResult.set({ protocolVersion: '1', serverSeq: 0, snapshots: [], automations: { create: {} }, _meta: getAgentHostExtensionInitializeResultMeta() }, undefined);
		store.clearConnection();
		assert.deepStrictEqual({ states, actions: connection.dispatched, requests: connection.runRequests }, {
			states: ['unavailable', 'loading', 'unavailable', 'ready', 'unavailable'],
			actions: [], requests: [],
		});

	});

	test('re-enabling an expired final date waits for the host-normalized response', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const created = await store.createAutomation({
			...createOptions(), enabled: false,
			disableConditions: [
				{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' },
			],
		});
		connection.suppressUpdatePublication = true;
		let settled = false;
		const pending = store.updateAutomation(created.id, { enabled: true }).then(result => { settled = true; return result; });
		await timeout(0);
		assert.strictEqual(settled, false);
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		connection.setAutomation({
			resource: 'ahp-automation:/unrelated', definition: create.definition, runs: [],
			operations: [AutomationOperation.Update, AutomationOperation.Run],
			createdAt: created.createdAt, modifiedAt: created.updatedAt,
		});
		await timeout(0);
		assert.strictEqual(settled, false);
		connection.setAutomation({
			resource: create.resource, definition: create.definition, runs: [],
			operations: [AutomationOperation.Update, AutomationOperation.Run],
			createdAt: created.createdAt, modifiedAt: new Date().toISOString(),
		});
		const updated = await pending;
		assert.deepStrictEqual([updated.enabled, updated.disableConditions], [false, created.disableConditions]);
	});

	test('update resolves when a refreshed subscription snapshot replays the accepted result', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection(true, true));
		store.setConnection(connection);
		const created = await store.createAutomation(createOptions());
		connection.publishUpdateThroughSnapshot = true;
		const updated = await store.updateAutomation(created.id, { name: 'Updated through snapshot' });
		assert.deepStrictEqual({
			name: updated.name,
			publishedActions: connection.dispatched.map(dispatch => dispatch.action.type),
		}, {
			name: 'Updated through snapshot',
			publishedActions: [ActionType.AutomationCreateRequested, ActionType.AutomationUpdateRequested],
		});
	});

	for (const withEndDate of [false, true]) {
		test(`preserves remote run-count automations with end date=${withEndDate} across edits and manual runs`, async () => {
			const { store } = reconnectable();
			const connection = disposables.add(new TestAutomationConnection());
			store.setConnection(connection);
			const created = await store.createAutomation(createOptions());
			const create = connection.dispatched[0].action;
			assert.ok(create.type === ActionType.AutomationCreateRequested);
			const cap = { kind: AutomationDisableConditionKind.AfterRuns, max: 5 } as const;
			const date = { kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T00:00:00Z' } as const;
			const conditions = withEndDate ? [date, cap] : [cap];
			connection.setAutomation({
				resource: create.resource, definition: { ...create.definition, disableConditions: conditions },
				runCount: 2, runs: [], operations: [AutomationOperation.Update, AutomationOperation.Run],
				createdAt: created.createdAt, modifiedAt: created.updatedAt,
			});
			const projected = store.getAutomation(created.id)!;
			const listed = store.automations.get().map(automation => automation.id);
			const updated = await store.updateAutomationIfUnchanged(created.id, { name: 'Renamed' }, projected);
			const unrelatedUpdate = connection.dispatched[1].action;
			assert.ok(unrelatedUpdate.type === ActionType.AutomationUpdateRequested);
			const updatedDate = { ...date, date: '2099-02-01T00:00:00Z' };
			const replaced = await store.updateAutomation(created.id, { disableConditions: [updatedDate] });
			const cleared = await store.updateAutomation(created.id, { disableConditions: [] });
			const run = await store.runAutomation(created.id);
			assert.deepStrictEqual({
				listed,
				projected: projected.disableConditions,
				updated: updated.kind,
				unrelatedConditions: unrelatedUpdate.changes.disableConditions,
				replaced: replaced.disableConditions,
				cleared: cleared.disableConditions,
				run: run.kind,
				requests: connection.runRequests,
			}, {
				listed: [created.id], projected: conditions, updated: 'updated', unrelatedConditions: undefined,
				replaced: [cap, updatedDate],
				cleared: [cap], run: 'dispatched', requests: [create.resource],
			});
			await assert.rejects(store.updateAutomation(created.id, { disableConditions: [{ ...cap, max: 10 }] }), /must remain unchanged/);
			await assert.rejects(store.createAutomation({ ...createOptions(), disableConditions: [cap] }), /must remain unchanged/);
		});
	}

	test('accepts host-normalized disabled state for an exhausted remote run cap', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const created = await store.createAutomation({ ...createOptions(), enabled: false });
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		const entry: AutomationEntry = {
			resource: create.resource,
			definition: { ...create.definition, disableConditions: [{ kind: AutomationDisableConditionKind.AfterRuns, max: 1 }] },
			runCount: 1, runs: [], operations: [AutomationOperation.Update, AutomationOperation.Run],
			createdAt: created.createdAt, modifiedAt: created.updatedAt,
		};
		connection.setAutomation(entry);
		connection.suppressUpdatePublication = true;
		const pending = store.updateAutomation(created.id, { enabled: true });
		await timeout(0);
		connection.setAutomation({ ...entry, modifiedAt: new Date().toISOString() });
		const updated = await pending;
		assert.deepStrictEqual({ enabled: updated.enabled, conditions: updated.disableConditions }, {
			enabled: false, conditions: entry.definition.disableConditions,
		});
	});

	test('unrelated catalogue changes cannot hide rejection of an expired-date re-enable', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const created = await store.createAutomation({
			...createOptions(), enabled: false,
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' }],
		});
		const create = connection.dispatched[0].action;
		assert.ok(create.type === ActionType.AutomationCreateRequested);
		connection.suppressUpdatePublication = true;
		const pending = store.updateAutomation(created.id, { enabled: true });
		const rejected = assert.rejects(pending);
		await timeout(0);
		connection.setAutomation({
			resource: 'ahp-automation:/unrelated', definition: create.definition, runs: [],
			operations: [AutomationOperation.Update, AutomationOperation.Run],
			createdAt: created.createdAt, modifiedAt: created.updatedAt,
		});
		await timeout(0);
		connection.rejectUpdate(create.resource);
		await rejected;
		assert.strictEqual(store.getAutomation(created.id)?.enabled, false);
	});

	test('capability removal and feature disablement revoke operations immediately', async () => {
		const { store, configuration } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const supported = connection.initializeResult.get()!;
		connection.initializeResult.set({ ...supported, automations: undefined }, undefined);
		assert.throws(() => store.runAutomation(automation.id), AutomationUnavailableError);
		connection.initializeResult.set(supported, undefined);
		await configuration.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, false);
		configuration.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([CHAT_AUTOMATIONS_ENABLED_SETTING]),
			change: { keys: [CHAT_AUTOMATIONS_ENABLED_SETTING], overrides: [] },
			affectsConfiguration: () => true,
		});
		assert.deepStrictEqual({
			state: store.catalogueState.get(),
			create: store.canCreateAutomation.get(),
			run: store.canRunAutomation(automation.id),
			update: store.canUpdateAutomation(automation.id),
			remove: store.canDeleteAutomation(automation.id),
			requests: connection.runRequests,
		}, { state: 'unavailable', create: false, run: false, update: false, remove: false, requests: [] });
	});

	test('requires autonomous authority on mixed-version hosts before subscribing or accepting definitions', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		const compatible = connection.initializeResult.get()!;
		for (const meta of [undefined, { 'vscode.autonomousAutomations': false }, { 'vscode.autonomousAutomations': 'true' }]) {
			connection.initializeResult.set({ ...compatible, _meta: meta }, undefined);
			store.setConnection(connection);
			assert.throws(() => store.createAutomation(createOptions()), /Update this Agent Host/);
			assert.deepStrictEqual({
				state: store.catalogueState.get(),
				canCreate: store.canCreateAutomation.get(),
				subscribed: connection.subscribedChannel,
				dispatched: connection.dispatched,
				runRequests: connection.runRequests,
			}, { state: 'unavailable', canCreate: false, subscribed: undefined, dispatched: [], runRequests: [] });
			assert.match(store.unavailableReason.get()!, /Update this Agent Host/);
			assert.strictEqual(store.unavailableReasonCode.get(), 'incompatible');
		}
		connection.initializeResult.set(compatible, undefined);
		const created = await store.createAutomation(createOptions());
		const upgraded = { ready: store.catalogueState.get(), canRun: store.canRunAutomation(created.id), reason: store.unavailableReason.get(), reasonCode: store.unavailableReasonCode.get() };
		connection.initializeResult.set({ ...compatible, _meta: undefined }, undefined);
		assert.throws(() => store.runAutomation(created.id), /Update this Agent Host/);
		assert.deepStrictEqual({ upgraded, downgraded: store.catalogueState.get(), runRequests: connection.runRequests }, {
			upgraded: { ready: 'ready', canRun: true, reason: undefined, reasonCode: undefined }, downgraded: 'unavailable', runRequests: [],
		});
	});

	test('reads already-migrated history without reading or rewriting a legacy definition ledger', () => {
		const { store, storage } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		const run: IAutomationRun = {
			id: 'old-run', automationId: 'automation', status: 'completed', trigger: 'manual',
			startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z',
			sessionResource: URI.parse('agent-host-copilotcli:/old-session'),
		};
		const archive = JSON.stringify({ version: 1, runs: [{ ...run, sessionResource: run.sessionResource?.toString(), leaderWindowId: 42 }] });
		storage.store('agentHostAutomation.legacyRunArchive.host', archive, StorageScope.APPLICATION, StorageTarget.MACHINE);
		storage.store('chat.automations.ledger', 'obsolete-ledger-not-readable', StorageScope.APPLICATION, StorageTarget.MACHINE);
		store.setConnection(connection);
		const automationId = 'host:ahp-automation:/automation';
		const history = store.runsFor(automationId).get();
		store.clearConnection();
		store.setConnection(connection);
		const serializeRuns = (runs: readonly IAutomationRun[]) => runs.map(run => ({ ...run, sessionResource: run.sessionResource?.toString() }));
		assert.deepStrictEqual({
			history: serializeRuns(history),
			reconnected: serializeRuns(store.runsFor(automationId).get()),
			archive: storage.get('agentHostAutomation.legacyRunArchive.host', StorageScope.APPLICATION),
			legacy: storage.get('chat.automations.ledger', StorageScope.APPLICATION),
			actions: connection.dispatched,
		}, {
			history: [{ ...run, id: 'host:legacy-automation-run:/old-run', automationId, sessionResource: run.sessionResource?.toString(), leaderWindowId: 42 }],
			reconnected: [{ ...run, id: 'host:legacy-automation-run:/old-run', automationId, sessionResource: run.sessionResource?.toString(), leaderWindowId: 42 }],
			archive, legacy: 'obsolete-ledger-not-readable', actions: [],
		});
	});

	test('cross-host targets are rejected before any host mutation', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const target = { kind: 'quickChat', providerId: 'another-host', sessionTypeId: 'copilotcli' } as const;
		const actionsBefore = connection.dispatched.length;
		await assert.rejects(store.createAutomation({ ...createOptions(), target }), /must belong/);
		await assert.rejects(store.updateAutomation(automation.id, { target }), /must belong/);
		assert.strictEqual(connection.dispatched.length, actionsBefore);
	});

	test('non-terminal archived rows remain inert history without rewriting storage or host runs', () => {
		const { store, storage } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		const archive = JSON.stringify({
			version: 1,
			runs: [{
				id: 'interrupted', automationId: 'automation', status: 'running', trigger: 'manual',
				startedAt: '2026-01-01T00:00:00Z', sessionResource: 'agent-host-copilotcli:/old-session', errorMessage: 'Lost tracking',
			}],
		});
		storage.store('agentHostAutomation.legacyRunArchive.host', archive, StorageScope.APPLICATION, StorageTarget.MACHINE);
		store.setConnection(connection);
		const [run] = store.runs.get();
		assert.deepStrictEqual({
			run: { ...run, sessionResource: run.sessionResource?.toString() },
			active: store.getActiveRunFor('host:ahp-automation:/automation'),
			archive: storage.get('agentHostAutomation.legacyRunArchive.host', StorageScope.APPLICATION),
			actions: connection.dispatched,
			requests: connection.runRequests,
		}, {
			run: {
				id: 'host:legacy-automation-run:/interrupted', automationId: 'host:ahp-automation:/automation', status: 'failed', trigger: 'manual',
				startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:00:00Z',
				sessionResource: 'agent-host-copilotcli:/old-session', errorMessage: 'Lost tracking',
			},
			active: undefined, archive, actions: [], requests: [],
		});
	});

	test('mutation guards run immediately before AHP dispatch, not before an asynchronous wait', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const automation = await store.createAutomation(createOptions());
		const dispatches = connection.dispatched.length;
		for (const operation of ['create', 'update', 'delete'] as const) {
			let permitted = true;
			const guard = () => {
				if (!permitted) {
					throw new Error('Mutation cancelled');
				}
			};
			const pending = operation === 'create'
				? store.createAutomation(createOptions(), guard)
				: operation === 'update'
					? store.updateAutomationIfUnchanged(automation.id, { name: 'Changed' }, automation, guard)
					: store.deleteAutomation(automation.id, guard);
			permitted = false;
			await assert.rejects(pending, /Mutation cancelled/);
		}
		assert.strictEqual(connection.dispatched.length, dispatches);
	});

	test('disconnecting before dispatch cannot mutate a stale host connection', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const pending = store.createAutomation(createOptions());
		store.clearConnection();
		await assert.rejects(pending, /Canceled/);
		assert.deepStrictEqual(connection.dispatched, []);
	});

	test('keep-history removes the definition but retains the owner name', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		await store.deleteAutomation(automation.id, undefined, { deleteHistory: false });
		assert.deepStrictEqual({
			definitions: store.automations.get(), name: store.getAutomationHistoryName(automation.id),
			requests: connection.historyDeletes.map(request => request.deleteHistory),
		}, { definitions: [], name: automation.name, requests: [false] });
	});

	test('retained runs preserve scheduled-chat provenance without a live definition', () => {
		const connection = disposables.add(new TestAutomationConnection());
		for (const scheduledChat of [false, true]) {
			const resource = `vendor-automation:/history-${scheduledChat}`;
			connection.setAutomation({
				resource,
				definition: {
					title: 'History', message: { text: '', origin: { kind: MessageKind.Automation } },
					session: {}, enabled: false, triggers: [],
				},
				runs: [{
					resource: `vendor-run:/history-${scheduledChat}`, automation: resource,
					origin: { kind: AutomationRunOriginKind.Manual },
					lifecycle: { status: AutomationRunStatus.Completed, createdAt: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z' },
					sessionCount: 0,
					_meta: withAgentHostScheduledChat(undefined, scheduledChat ? {} : undefined),
				}],
				operations: [],
				createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z',
				_meta: withAgentHostAutomationHistoryState(undefined, 'retained'),
			});
		}
		const store = disposables.add(new AgentHostAutomationStore('host', connection, undefined, new NullLogService(), disposables.add(new InMemoryStorageService()), activeClientService));
		assert.deepStrictEqual({
			definitions: store.automations.get(),
			runs: store.runs.get().map(run => ({ id: run.id, purpose: run.purpose })),
		}, {
			definitions: [],
			runs: [
				{ id: 'host:vendor-run:/history-false', purpose: undefined },
				{ id: 'host:vendor-run:/history-true', purpose: 'scheduledChat' },
			],
		});
	});

	test('distinguishes active and interrupted retained history deletion', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const first = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		await store.deleteAutomation(first.id, undefined, { deleteHistory: false });
		const release = new DeferredPromise<void>();
		connection.historyDeleteBarrier = release.p;
		const deletion = store.deleteAutomationHistory(first.id);
		await connection.historyDeleteStarted.p;
		const active = { state: store.getAutomationHistoryState(first.id), canDelete: store.canDeleteAutomationHistory(first.id) };
		release.complete();
		await deletion;

		const second = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		await store.deleteAutomation(second.id, undefined, { deleteHistory: false });
		connection.historyDeleteBarrier = undefined;
		connection.historyDeleteError = new Error('offline');
		await assert.rejects(store.deleteAutomationHistory(second.id), /offline/);

		assert.deepStrictEqual({
			active,
			completed: store.getAutomationHistoryState(first.id),
			interrupted: { state: store.getAutomationHistoryState(second.id), canDelete: store.canDeleteAutomationHistory(second.id) },
		}, {
			active: { state: 'deleting', canDelete: false },
			completed: undefined,
			interrupted: { state: 'interrupted', canDelete: true },
		});
	});

	test('preserves interrupted deletion retry for older hosts', () => {
		const connection = disposables.add(new TestAutomationConnection());
		connection.initializeResult.set({
			...connection.initializeResult.get()!,
			_meta: { 'vscode.automationHistory': true },
		}, undefined);
		connection.setAutomation({
			resource: 'ahp-automation:/history',
			definition: {
				title: 'History',
				message: { text: '', origin: { kind: MessageKind.Automation } },
				session: {},
				enabled: false,
				triggers: [],
			},
			runs: [],
			operations: [],
			createdAt: '2026-01-01T00:00:00Z',
			modifiedAt: '2026-01-01T00:00:00Z',
			_meta: withAgentHostAutomationHistoryState(undefined, 'deleting'),
		});
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), disposables.add(new InMemoryStorageService()), activeClientService));

		assert.deepStrictEqual({
			state: store.getAutomationHistoryState('local-agent-host:ahp-automation:/history'),
			canDelete: store.canDeleteAutomationHistory('local-agent-host:ahp-automation:/history'),
		}, {
			state: 'interrupted',
			canDelete: true,
		});
	});

	for (const outcome of ['acknowledged', 'unacknowledged', 'failureBeforePublication'] as const) {
		test(`legacy cleanup requires exact backend acknowledgement (${outcome})`, async () => {
			const connection = disposables.add(new TestAutomationConnection());
			const storage = disposables.add(new InMemoryStorageService());
			connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
			const mapper: IAgentHostAutomationBoundaryMapper = {
				toHost: uri => uri, fromHost: uri => uri, resourceSchemeForProvider: () => 'agent-host-mock',
				resolveBackendSession: uri => uri.toString() === 'agent-host-mock:/frontend' ? URI.parse('ahp-session://tenant/backend') : undefined,
			};
			const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, mapper, new NullLogService(), storage, activeClientService));
			const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
			const archiveKey = 'agentHostAutomation.legacyRunArchive.local-agent-host';
			const created = connection.dispatched.find(item => item.action.type === ActionType.AutomationCreateRequested);
			assert.ok(created?.action.type === ActionType.AutomationCreateRequested);
			const row = { automationId: URI.parse(created.action.resource).path.slice(1), status: 'completed', trigger: 'manual', startedAt: '2026-01-01T00:00:00Z' };
			const unresolved = { ...row, id: 'unresolved', sessionResource: 'agent-host-mock:/unresolved' };
			const unsupported = { id: 'future', futureShape: true };
			const original = {
				version: 1, runs: [
					{ ...row, id: 'resolved', sessionResource: 'agent-host-mock:/frontend' }, unresolved, unsupported,
				]
			};
			storage.store(archiveKey, JSON.stringify(original), StorageScope.APPLICATION, StorageTarget.MACHINE);
			if (outcome === 'unacknowledged') {
				connection.historyDeleteAcknowledgements = [];
			}
			if (outcome === 'failureBeforePublication') {
				connection.historyDeleteError = new Error('offline');
				connection.historyDeleteErrorBeforePublication = true;
				await assert.rejects(store.deleteAutomation(automation.id, undefined, { deleteHistory: true }), /offline/);
				connection.historyDeleteError = undefined;
				await connection.deleteAutomation(created.action.resource, true);
			} else {
				await store.deleteAutomation(automation.id, undefined, { deleteHistory: true });
			}
			assert.deepStrictEqual({
				request: connection.historyDeletes[0].sessions,
				archive: JSON.parse(storage.get(archiveKey, StorageScope.APPLICATION)!),
				journal: storage.get(`${archiveKey}.acknowledgedCleanup`, StorageScope.APPLICATION),
			}, {
				request: ['ahp-session://tenant/backend'],
				archive: outcome === 'acknowledged' ? { version: 1, runs: [unresolved, unsupported] } : original,
				journal: undefined,
			});
		});
	}

	test('resumes a receipted history deletion after the response is lost', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const mapper: IAgentHostAutomationBoundaryMapper = {
			toHost: uri => uri, fromHost: uri => uri, resourceSchemeForProvider: () => 'agent-host-mock',
			resolveBackendSession: uri => uri.toString() === 'agent-host-mock:/frontend' ? URI.parse('ahp-session://tenant/backend') : undefined,
		};
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, mapper, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		const created = connection.dispatched.find(item => item.action.type === ActionType.AutomationCreateRequested);
		assert.ok(created?.action.type === ActionType.AutomationCreateRequested);
		const archiveKey = 'agentHostAutomation.legacyRunArchive.local-agent-host';
		storage.store(archiveKey, JSON.stringify({
			version: 1,
			runs: [{
				id: 'legacy', automationId: URI.parse(created.action.resource).path.slice(1),
				status: 'completed', trigger: 'manual', startedAt: '2026-01-01T00:00:00Z',
				sessionResource: 'agent-host-mock:/frontend',
			}],
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		connection.historyDeleteError = new Error('response lost');

		await assert.rejects(store.deleteAutomation(automation.id), /response lost/);
		const requestKey = `${archiveKey}.pendingDeletion`;
		const pending = JSON.parse(storage.get(requestKey, StorageScope.APPLICATION)!);
		const requestId = pending.requests[0].requestId;
		connection.historyDeleteError = undefined;
		store.dispose();
		disposables.add(new AgentHostAutomationStore('local-agent-host', connection, mapper, new NullLogService(), storage, activeClientService));
		await connection.historyDeletionAcknowledged.p;
		await timeout(0);

		assert.deepStrictEqual({
			requestIds: connection.historyDeletes.map(request => request.requestId),
			archive: JSON.parse(storage.get(archiveKey, StorageScope.APPLICATION)!),
			pending: storage.get(requestKey, StorageScope.APPLICATION),
			acknowledged: connection.historyDeletionAcknowledgements,
		}, {
			requestIds: [requestId, requestId],
			archive: { version: 1, runs: [] },
			pending: undefined,
			acknowledged: [requestId],
		});
	});

	test('concurrent history deletion reuses one durable request', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		const flushStarted = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		let firstFlush = true;
		storage.flush = async () => {
			if (firstFlush) {
				firstFlush = false;
				flushStarted.complete();
				await release.p;
			}
		};

		const first = store.deleteAutomation(automation.id);
		await flushStarted.p;
		const second = store.deleteAutomation(automation.id);
		assert.strictEqual(connection.historyDeletes.length, 0, 'dispatch waits for the durable request');
		release.complete();
		await Promise.all([first, second]);

		assert.deepStrictEqual({
			requests: connection.historyDeletes.map(request => request.requestId),
			acknowledged: connection.historyDeletionAcknowledgements,
			pending: storage.get('agentHostAutomation.legacyRunArchive.local-agent-host.pendingDeletion', StorageScope.APPLICATION),
		}, {
			requests: [connection.historyDeletes[0].requestId],
			acknowledged: [connection.historyDeletes[0].requestId],
			pending: undefined,
		});
	});

	test('rechecks deletion guard after journaling and retires an unsent request', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		const flushStarted = new DeferredPromise<void>();
		const releaseFlush = new DeferredPromise<void>();
		let flushes = 0;
		storage.flush = async () => {
			flushes++;
			if (flushes === 1) {
				flushStarted.complete();
				await releaseFlush.p;
			}
		};
		let permitted = true;
		let guardChecks = 0;
		const deletion = store.deleteAutomation(automation.id, () => {
			guardChecks++;
			if (!permitted) {
				throw new Error('Mutation cancelled');
			}
		});
		await flushStarted.p;
		permitted = false;
		releaseFlush.complete();

		await assert.rejects(deletion, /Mutation cancelled/);
		store.dispose();
		disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		await timeout(0);

		assert.deepStrictEqual({
			guardChecks,
			flushes,
			requests: connection.historyDeletes,
			pending: storage.get('agentHostAutomation.legacyRunArchive.local-agent-host.pendingDeletion', StorageScope.APPLICATION),
		}, {
			guardChecks: 2,
			flushes: 2,
			requests: [],
			pending: undefined,
		});
	});

	test('resumes acknowledged archive cleanup after a local flush failure', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		const created = connection.dispatched.find(item => item.action.type === ActionType.AutomationCreateRequested);
		assert.ok(created?.action.type === ActionType.AutomationCreateRequested);
		const action = created.action;
		const key = 'agentHostAutomation.legacyRunArchive.local-agent-host';
		storage.store(key, JSON.stringify({
			version: 1, runs: [{
				id: 'legacy', automationId: URI.parse(action.resource).path.slice(1),
				status: 'completed', trigger: 'manual', startedAt: '2026-01-01T00:00:00Z',
			}]
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		let flushes = 0;
		storage.flush = async () => {
			flushes++;
			if (flushes === 2) {
				throw new Error('disk unavailable');
			}
		};
		await assert.rejects(store.deleteAutomation(automation.id), /disk unavailable/);
		const acknowledged = storage.get(`${key}.acknowledgedCleanup`, StorageScope.APPLICATION);
		store.dispose();
		disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		await connection.historyDeletionAcknowledged.p;
		await timeout(0);
		assert.deepStrictEqual({
			acknowledged: acknowledged ? JSON.parse(acknowledged) : undefined,
			archive: JSON.parse(storage.get(key, StorageScope.APPLICATION)!),
			journal: storage.get(`${key}.acknowledgedCleanup`, StorageScope.APPLICATION),
		}, {
			acknowledged: { version: 1, intents: [{ resource: action.resource, rowIds: ['legacy'] }] },
			archive: { version: 1, runs: [] }, journal: undefined,
		});
	});

	test('unreadable optional archive does not prevent deleting host history', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		connection.initializeResult.set({ ...connection.initializeResult.get()!, _meta: getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true) }, undefined);
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({ ...createOptions(), target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' } });
		const key = 'agentHostAutomation.legacyRunArchive.local-agent-host';
		storage.store(key, '{', StorageScope.APPLICATION, StorageTarget.MACHINE);
		await store.deleteAutomation(automation.id);
		assert.deepStrictEqual({ raw: storage.get(key, StorageScope.APPLICATION), requests: connection.historyDeletes.map(request => request.sessions) }, { raw: '{', requests: [[]] });
	});

	test('reports loading until the authoritative catalogue is ready', () => {
		const connection = new TestAutomationConnection(false);
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const loading = store.catalogueState.get();
		connection.setCatalogAvailable();

		assert.deepStrictEqual({
			loading,
			afterSnapshot: store.catalogueState.get(),
		}, {
			loading: 'loading',
			afterSnapshot: 'ready',
		});
	});

	test('reports catalogue errors after the ready state was observed', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});

		const ready = store.catalogueState.get();
		connection.setCatalogError(new Error('catalogue unavailable'));

		assert.deepStrictEqual({
			ready,
			afterError: store.catalogueState.get(),
		}, {
			ready: 'ready',
			afterError: 'error',
		});
	});

	test('uses the exact catalogue channel and projects authoritative creates', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		connection.runPrimarySession = 'ahp-session:/session';
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));

		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			mode: 'agent',
			permissionLevel: 'autopilot',
		});
		const create = connection.dispatched[0].action;
		const trigger = create.type === ActionType.AutomationCreateRequested ? create.definition.triggers[0] : undefined;

		assert.deepStrictEqual({
			catalogueState: store.catalogueState.get(),
			subscribedChannel: connection.subscribedChannel,
			dispatchChannel: connection.dispatched[0].channel,
			definitionMeta: create.type === ActionType.AutomationCreateRequested ? create.definition._meta : undefined,
			sessionConfig: create.type === ActionType.AutomationCreateRequested ? create.definition.session.config : undefined,
			triggerExpression: trigger?.kind === AutomationTriggerKind.Schedule ? trigger.schedule.expression : undefined,
			automation: {
				name: automation.name,
				prompt: automation.prompt,
				schedule: automation.schedule,
				target: automation.target,
				enabled: automation.enabled,
			},
		}, {
			catalogueState: 'ready',
			subscribedChannel: URI.parse(AUTOMATION_CATALOG_URI).toString(),
			dispatchChannel: AUTOMATION_CATALOG_URI,
			definitionMeta: undefined,
			sessionConfig: { mode: 'autopilot', autoApprove: 'assisted' },
			triggerExpression: '30 9 * * *',
			automation: {
				name: 'Review changes',
				prompt: 'Review the current changes.',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
				enabled: true,
			},
		});
	});

	test('maps the continue-session choice to the previous-session target, which turning it off replaces', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const supportedBefore = store.supportsContinueSession('local-agent-host');
		const initializeResult = connection.initializeResult.get()!;
		connection.initializeResult.set({ ...initializeResult, automations: { ...initializeResult.automations, targets: { previousSession: {} } } }, undefined);
		const created = await store.createAutomation({
			name: 'Daily status', prompt: 'What changed since yesterday?',
			schedule: { interval: 'cron', cronExpression: '0 9 * * *', cronTimeZone: 'UTC', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
			continueSession: true,
		});
		const renamed = await store.updateAutomation(created.id, { name: 'Renamed' });
		const turnedOff = await store.updateAutomation(created.id, { continueSession: false });

		assert.deepStrictEqual({
			supported: [supportedBefore, store.supportsContinueSession('local-agent-host'), store.supportsContinueSession('other-host')],
			continueSession: [created, renamed, turnedOff].map(automation => automation.continueSession),
			targets: connection.dispatched.map(({ action }) => action.type === ActionType.AutomationCreateRequested ? action.definition.target : action.type === ActionType.AutomationUpdateRequested ? action.changes.target : undefined),
		}, {
			supported: [false, true, false],
			continueSession: [true, true, undefined],
			targets: [{ kind: AutomationTargetKind.PreviousSession }, { kind: AutomationTargetKind.PreviousSession }, { kind: AutomationTargetKind.NewSession }],
		});
	});

	test('disables Run and Edit with a reason for a continue-session automation on a connection that cannot continue chats', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('remote-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const initializeResult = connection.initializeResult.get()!;
		connection.initializeResult.set({ ...initializeResult, automations: { ...initializeResult.automations, targets: { previousSession: {} } } }, undefined);
		const continuing = await store.createAutomation({
			name: 'Daily status', prompt: 'What changed since yesterday?',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'remote-agent-host', sessionTypeId: 'mock' },
			continueSession: true,
		});
		const fresh = await store.createAutomation({
			name: 'Fresh status', prompt: 'What changed since yesterday?',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'remote-agent-host', sessionTypeId: 'mock' },
		});
		const actions = () => [continuing.id, fresh.id].map(id => ({
			run: store.canRunAutomation(id), update: store.canUpdateAutomation(id), remove: store.canDeleteAutomation(id),
			reason: store.getAutomation(id)?.readOnlyReason,
		}));
		const supported = actions();
		connection.initializeResult.set(initializeResult, undefined);

		assert.deepStrictEqual({ supported, unsupported: actions() }, {
			supported: [
				{ run: true, update: true, remove: true, reason: undefined },
				{ run: true, update: true, remove: true, reason: undefined },
			],
			unsupported: [
				{ run: false, update: false, remove: true, reason: 'This automation continues its previous chat, which is unavailable on this connection.' },
				{ run: true, update: true, remove: true, reason: undefined },
			],
		});
	});

	test('defaults new cron triggers to the client local time zone rather than UTC', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		await store.createAutomation({
			name: 'Local morning review', prompt: 'Review changes.',
			schedule: { interval: 'cron', cronExpression: '0 9 * * MON-FRI', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});
		const create = connection.dispatched[0].action;
		const trigger = create.type === ActionType.AutomationCreateRequested ? create.definition.triggers[0] : undefined;
		const schedule = trigger?.kind === AutomationTriggerKind.Schedule ? trigger.schedule : undefined;
		const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const formatter = safeIntl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).value;
		assert.deepStrictEqual({
			schedule,
			nextLocalTimes: ['2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z'].map(after =>
				schedule && formatter.format(nextAutomationCronOccurrence(schedule.expression, schedule.timeZone, new Date(after)))),
		}, {
			schedule: { expression: '0 9 * * MON-FRI', timeZone },
			nextLocalTimes: ['09:00', '09:00'],
		});
	});

	for (const [expression, preset] of [
		['1 * * * *', 'hourly'],
		['1 9 * * *', 'daily'],
		['1 9 * * 1-5', 'weekdays'],
		['1 9 * * 1', 'weekly'],
	] as const) {
		test(`keeps CRON instead of inferring ${preset} across serialized mutations and reconnect`, async () => {
			const connection = disposables.add(new class extends TestAutomationConnection {
				override dispatch(channel: string, action: Parameters<IAgentConnection['dispatch']>[1]): void {
					super.dispatch(channel, JSON.parse(JSON.stringify(action)));
				}
			}());
			const storage = disposables.add(new InMemoryStorageService());
			const createStore = () => disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
			const store = createStore();
			const schedule = {
				interval: 'cron' as const, cronExpression: expression, cronTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
				scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0,
			};
			const created = await store.createAutomation({
				name: 'CRON review', prompt: 'Review changes.', schedule,
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
			});
			const create = connection.dispatched[0].action;
			assert.ok(create.type === ActionType.AutomationCreateRequested);
			store.dispose();
			const reopened = createStore();
			const restored = reopened.getAutomation(created.id)!;
			const renamed = await reopened.updateAutomation(created.id, { name: 'Renamed' });
			const rename = connection.dispatched.at(-1)?.action;
			assert.ok(rename?.type === ActionType.AutomationUpdateRequested);
			const changedSchedule = { ...schedule, cronExpression: expression.replace(/^1 /, '2 ') };
			const edited = await reopened.updateAutomation(created.id, { schedule: changedSchedule });
			const switched = await reopened.updateAutomation(created.id, { schedule: { interval: preset, scheduleHour: 9, scheduleMinute: 1, scheduleDay: 1 } });
			const switchAction = connection.dispatched.at(-1)?.action;
			assert.ok(switchAction?.type === ActionType.AutomationUpdateRequested);
			const switchedBack = await reopened.updateAutomation(created.id, { schedule });
			assert.deepStrictEqual({
				schedules: [created, restored, renamed, switchedBack].map(automation => automation.schedule),
				edited: edited.schedule,
				switched: switched.schedule.interval,
				renamedTriggers: rename.changes.triggers,
				clearedMeta: switchAction.changes._meta,
			}, {
				schedules: [schedule, schedule, schedule, schedule],
				edited: changedSchedule,
				switched: preset,
				renamedTriggers: create.definition.triggers,
				clearedMeta: {},
			});
		});
	}

	test('round trips cron expressions and their time zone through host create and update', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const schedule = {
			interval: 'cron' as const, cronExpression: '20-59/15 * * * MON-FRI', cronTimeZone: 'Europe/Berlin',
			scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0,
		};
		const created = await store.createAutomation({
			name: 'Cron review', prompt: 'Review changes.', schedule,
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});
		const updated = await store.updateAutomation(created.id, { name: 'Renamed cron review', schedule: created.schedule });
		const create = connection.dispatched[0].action;
		const trigger = create.type === ActionType.AutomationCreateRequested ? create.definition.triggers[0] : undefined;
		assert.deepStrictEqual({
			created: created.schedule,
			updated: updated.schedule,
			wire: trigger?.kind === AutomationTriggerKind.Schedule ? trigger.schedule : undefined,
		}, {
			created: schedule,
			updated: schedule,
			wire: { expression: schedule.cronExpression, timeZone: schedule.cronTimeZone },
		});
		for (const change of [{ cronExpression: '*/3 * * * MON-FRI' }, { cronTimeZone: 'UTC' }]) {
			const current = store.getAutomation(created.id)!;
			await store.updateAutomation(created.id, { schedule: { ...current.schedule, ...change } });
			assert.strictEqual((await store.updateAutomationIfUnchanged(created.id, { name: 'Stale edit' }, current)).kind, 'conflict');
		}
	});

	test('rejects a missing cron expression before dispatching a definition', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		await assert.rejects(store.createAutomation({
			name: 'Cron', prompt: 'Review',
			schedule: { interval: 'cron', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		}), /A cron expression is required\./);
		assert.deepStrictEqual(connection.dispatched, []);
	});

	test('projects numeric and named weekdays as weekly presets', () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const timestamp = new Date().toISOString();
		for (const { value, day } of [{ value: '7', day: 0 }, { value: 'SUN', day: 0 }, { value: 'mon', day: 1 }]) {
			connection.setAutomation({
				resource: `ahp-automation:/${value}`,
				definition: {
					title: `${value} review`,
					message: { text: 'Review changes.', origin: { kind: MessageKind.Automation } },
					session: { provider: 'mock' },
					enabled: true,
					triggers: [{
						id: `host-${value}`,
						kind: AutomationTriggerKind.Schedule,
						schedule: { expression: `30 9 * * ${value}`, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' },
					}],
				},
				runs: [],
				operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
				createdAt: timestamp,
				modifiedAt: timestamp,
			});
			assert.deepStrictEqual(store.getAutomation(`local-agent-host:ahp-automation:/${value}`)?.schedule, {
				interval: 'weekly',
				scheduleHour: 9,
				scheduleMinute: 30,
				scheduleDay: day,
			});
		}
	});

	test('does not forward generic chat modes to Agent Host session config', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));

		await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			mode: 'agent',
			permissionLevel: 'default',
		});

		const create = connection.dispatched[0].action;
		assert.deepStrictEqual(
			create.type === ActionType.AutomationCreateRequested ? create.definition.session.config : undefined,
			{ autoApprove: 'default' },
		);
	});

	test('applies legacy Autopilot configuration to the default provider', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));

		await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: {
				kind: 'workspace',
				folderUri: URI.file('/workspace'),
				providerId: 'local-agent-host',
				sessionTypeId: undefined,
				isolation: { kind: 'default' },
			},
			mode: 'agent',
			permissionLevel: 'autopilot',
		});

		const create = connection.dispatched[0].action;
		assert.deepStrictEqual(
			create.type === ActionType.AutomationCreateRequested ? create.definition.session.config : undefined,
			{ mode: 'autopilot', autoApprove: 'assisted' },
		);
	});

	test('preserves Agent Host config on an unrelated canonical update', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			mode: 'autopilot',
			permissionLevel: 'assisted',
		});

		const current = store.getAutomation(automation.id);
		await store.updateAutomation(automation.id, {
			name: 'Review renamed changes',
			sessionTemplate: current?.sessionTemplate,
		});

		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual(
			update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
			{ mode: 'autopilot', autoApprove: 'assisted' },
		);
	});

	test('does not apply legacy Copilot configuration to another session type', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));

		await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'claude' },
			mode: 'agent',
			permissionLevel: 'autopilot',
		});

		const create = connection.dispatched[0].action;
		assert.deepStrictEqual(
			create.type === ActionType.AutomationCreateRequested ? create.definition.session : undefined,
			{
				provider: 'claude',
				model: undefined,
				agent: undefined,
				workingDirectories: undefined,
				config: undefined,
			},
		);
	});

	for (const selection of ['on', 'off', 'default']) {
		test(`automation templates round-trip sandbox selection ${selection}`, async () => {
			const connection = disposables.add(new TestAutomationConnection());
			const storage = disposables.add(new InMemoryStorageService());
			const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
			const automation = await store.createAutomation({
				name: 'Sandbox selection',
				prompt: 'Review changes.',
				schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
				sessionTemplate: { config: { sandboxEnabled: selection } },
			});
			const create = connection.dispatched[0].action;
			connection.setFirstAutomationSessionConfig({ sandboxEnabled: selection === 'off' ? 'on' : 'off' });
			await store.updateAutomation(automation.id, { sessionTemplate: { config: { sandboxEnabled: selection } } });
			const update = connection.dispatched.at(-1)?.action;

			assert.deepStrictEqual({
				created: create.type === ActionType.AutomationCreateRequested ? create.definition.session.config : undefined,
				projected: automation.sessionTemplate?.config,
				updated: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
				reopened: store.getAutomation(automation.id)?.sessionTemplate?.config,
			}, {
				created: { sandboxEnabled: selection },
				projected: { sandboxEnabled: selection },
				updated: { sandboxEnabled: selection },
				reopened: { sandboxEnabled: selection },
			});
		});
	}

	test('automation template reset clears sandbox preference while preserving definition-owned permissions', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Sandbox reset',
			prompt: 'Review changes.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});
		const permissions = { allow: ['Shell(echo *)'], deny: [] };
		connection.setFirstAutomationSessionConfig({ sandboxEnabled: 'off', permissions });

		await store.updateAutomation(automation.id, { sessionTemplate: null });
		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual({
			updated: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
			reopened: store.getAutomation(automation.id)?.sessionTemplate,
		}, {
			updated: { permissions },
			reopened: undefined,
		});
	});

	test('host-authored sandbox preferences survive an Automation template round-trip', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Host sandbox preference',
			prompt: 'Review changes.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});
		const hostConfig = {
			sandboxEnabled: 'off',
			[SessionConfigKey.Permissions]: { allow: ['Shell(echo *)'], deny: [] },
			[SessionConfigKey.WorktreeBranchPrefix]: 'host-prefix/',
			[SessionConfigKey.AgentMerge]: true,
		};
		connection.setFirstAutomationSessionConfig({
			...hostConfig,
			[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'source ~/.bashrc' }],
		});
		const projected = store.getAutomation(automation.id)?.sessionTemplate;
		await store.updateAutomation(automation.id, { name: 'Renamed', sessionTemplate: projected });
		const update = connection.dispatched.at(-1)?.action;

		assert.deepStrictEqual({
			projected,
			updated: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
			reopened: store.getAutomation(automation.id)?.sessionTemplate,
		}, {
			projected: { config: { sandboxEnabled: 'off' } },
			updated: hostConfig,
			reopened: { config: { sandboxEnabled: 'off' } },
		});
	});

	test('filters session-owned values from canonical templates', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));

		await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			sessionTemplate: {
				config: {
					mode: 'plan',
					providerOption: true,
					[SessionConfigKey.Permissions]: { allow: ['Shell(echo *)'], deny: [] },
					[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'source ~/.bashrc' }],
				},
			},
		});

		const create = connection.dispatched[0].action;
		assert.deepStrictEqual(
			create.type === ActionType.AutomationCreateRequested ? create.definition.session.config : undefined,
			{ mode: 'plan', providerOption: true },
		);
	});

	test('clears provider configuration and agent with an explicit template reset', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'claude' },
			sessionTemplate: {
				modelId: 'model',
				modelConfiguration: { thinkingLevel: 'low' },
				agent: { uri: 'file:///agents/reviewer.agent.md' },
				config: { mode: 'plan', providerOption: true },
			},
		});
		const permissions = {
			allow: ['Shell(echo *)'],
			deny: [],
		};
		connection.setFirstAutomationSessionConfig({
			[SessionConfigKey.Permissions]: permissions,
			[SessionConfigKey.Mode]: 'plan',
			providerOption: true,
		});

		await store.updateAutomation(automation.id, { sessionTemplate: null });

		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual(
			update?.type === ActionType.AutomationUpdateRequested ? update.changes.session : undefined,
			{
				provider: 'claude',
				model: undefined,
				agent: undefined,
				workingDirectories: undefined,
				config: { [SessionConfigKey.Permissions]: permissions },
			},
		);
	});

	test('drops provider configuration when retargeting to another session type', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			mode: 'autopilot',
			permissionLevel: 'assisted',
		});

		await store.updateAutomation(automation.id, {
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'claude' },
		});

		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual(
			update?.type === ActionType.AutomationUpdateRequested ? update.changes.session : undefined,
			{
				provider: 'claude',
				model: undefined,
				agent: undefined,
				workingDirectories: undefined,
				config: undefined,
			},
		);
	});

	test('round-trips the complete Agent Host session template', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
		}, new NullLogService(), storage, activeClientService));
		const sessionTemplate = {
			modelId: 'agent-host-copilotcli:auto',
			modelConfiguration: { thinkingLevel: 'low', futureOption: 'preserved' },
			agent: { uri: 'file:///agents/reviewer.agent.md' },
			config: {
				mode: 'plan',
				autoApprove: 'assisted',
				providerOption: { enabled: true },
			},
		};

		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: {
				kind: 'workspace',
				folderUri: URI.file('/workspace'),
				providerId: 'local-agent-host',
				sessionTypeId: 'copilotcli',
				isolation: { kind: 'folder' },
			},
			sessionTemplate,
		});
		await assert.rejects(
			store.updateAutomation(automation.id, { permissionLevel: 'autoApprove' }),
			/cannot be updated through legacy configuration aliases/,
		);
		const updatedTemplate = {
			...sessionTemplate,
			modelId: 'agent-host-copilotcli:gpt-5',
			config: {
				...sessionTemplate.config,
				mode: 'interactive',
				autoApprove: 'autoApprove',
			},
		};
		await store.updateAutomation(automation.id, {
			name: 'Review renamed changes',
			sessionTemplate: updatedTemplate,
		});

		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual({
			projected: store.getAutomation(automation.id)?.sessionTemplate,
			updatedSession: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session : undefined,
		}, {
			projected: updatedTemplate,
			updatedSession: {
				provider: 'copilotcli',
				model: { id: 'gpt-5', config: sessionTemplate.modelConfiguration },
				agent: { uri: 'file:///agents/reviewer.agent.md' },
				workingDirectories: ['file:///workspace'],
				config: {
					mode: 'interactive',
					autoApprove: 'autoApprove',
					providerOption: { enabled: true },
					isolation: 'folder',
				},
			},
		});
	});

	test('rejects model configuration without a model identifier instead of dropping it', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const options = {
			name: 'Model configuration',
			prompt: 'Review changes.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		} as const;
		await assert.rejects(store.createAutomation({
			...options,
			sessionTemplate: { modelConfiguration: { thinkingLevel: 'low' } },
		}), /model configuration requires a model identifier/);
		const sessionTemplate = { modelId: 'model', modelConfiguration: { thinkingLevel: 'low' } };
		const automation = await store.createAutomation({ ...options, sessionTemplate });
		const dispatched = connection.dispatched.length;
		await assert.rejects(store.updateAutomation(automation.id, {
			sessionTemplate: { modelConfiguration: {} },
		}), /model configuration requires a model identifier/);

		assert.deepStrictEqual({
			template: store.getAutomation(automation.id)?.sessionTemplate,
			additionalActions: connection.dispatched.length - dispatched,
		}, {
			template: sessionTemplate,
			additionalActions: 0,
		});
	});

	test('explicit empty and omitted model configuration replace stale model options', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Reset model configuration',
			prompt: 'Review changes.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			sessionTemplate: { modelId: 'model', modelConfiguration: { thinkingLevel: 'low', futureOption: true } },
		});
		const empty = await store.updateAutomation(automation.id, { sessionTemplate: { modelId: 'model', modelConfiguration: {} } });
		const emptyAction = connection.dispatched.at(-1)?.action;
		const reset = await store.updateAutomation(automation.id, { sessionTemplate: { modelId: 'model' } });
		const resetAction = connection.dispatched.at(-1)?.action;

		assert.deepStrictEqual({
			empty: empty.sessionTemplate,
			emptyModel: emptyAction?.type === ActionType.AutomationUpdateRequested ? emptyAction.changes.session?.model : undefined,
			reset: reset.sessionTemplate,
			resetModel: resetAction?.type === ActionType.AutomationUpdateRequested ? resetAction.changes.session?.model : undefined,
		}, {
			empty: { modelId: 'model', modelConfiguration: {} },
			emptyModel: { id: 'model', config: {} },
			reset: { modelId: 'model' },
			resetModel: { id: 'model' },
		});
	});

	test('applies the first flat permission update when the projected session template is empty', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Review changes',
			prompt: 'Review the current changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});

		await store.updateAutomation(automation.id, { permissionLevel: 'autoApprove' });

		const update = connection.dispatched.at(-1)?.action;
		assert.deepStrictEqual(
			update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
			{ autoApprove: 'autoApprove' },
		);
	});

	test('creates and edits Weekdays with one local Monday-Friday cron trigger', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Weekday review', prompt: 'Review changes.',
			schedule: { interval: 'weekdays', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 6 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});
		const create = connection.dispatched[0].action;
		const updated = await store.updateAutomation(automation.id, {
			schedule: { interval: 'weekdays', scheduleHour: 17, scheduleMinute: 45, scheduleDay: 0 },
		});
		const update = connection.dispatched.at(-1)?.action;
		const trigger = (expression: string) => [{
			id: 'schedule', kind: AutomationTriggerKind.Schedule,
			schedule: { expression, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' },
			misfirePolicy: AutomationMisfirePolicy.RunOnce,
		}];
		assert.deepStrictEqual({
			createdSchedule: automation.schedule,
			createdTriggers: create.type === ActionType.AutomationCreateRequested ? create.definition.triggers : undefined,
			updatedSchedule: updated.schedule,
			updatedTriggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
		}, {
			createdSchedule: { interval: 'weekdays', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			createdTriggers: trigger('30 9 * * 1-5'),
			updatedSchedule: { interval: 'weekdays', scheduleHour: 17, scheduleMinute: 45, scheduleDay: 0 },
			updatedTriggers: trigger('45 17 * * 1-5'),
		});
	});

	for (const day of ['1-5', 'MON-FRI', 'mon-fri', 'MoN-FrI', '1,2,3,4,5', '1-6']) {
		for (const foreignTimeZone of [false, true]) {
			test(`projects host weekday field ${day} in ${foreignTimeZone ? 'a foreign' : 'the local'} time zone without losing its schedule`, async () => {
				const connection = disposables.add(new TestAutomationConnection());
				const storage = disposables.add(new InMemoryStorageService());
				const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
				const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
				const timeZone = foreignTimeZone ? (localTimeZone === 'UTC' ? 'Asia/Tokyo' : 'UTC') : localTimeZone;
				const triggers: AutomationEntry['definition']['triggers'] = [{
					id: 'host-weekdays', kind: AutomationTriggerKind.Schedule,
					schedule: { expression: `30 9 * * ${day}`, timeZone },
					misfirePolicy: AutomationMisfirePolicy.RunOnce,
				}];
				const timestamp = new Date().toISOString();
				const entry: AutomationEntry = {
					resource: 'ahp-automation:/host-weekdays',
					definition: {
						title: 'Host weekdays',
						message: { text: 'Review changes.', origin: { kind: MessageKind.Automation } },
						session: { provider: 'mock' }, enabled: true, triggers,
					},
					runs: [],
					operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
					createdAt: timestamp, modifiedAt: timestamp,
				};
				connection.setAutomation(entry);
				const id = 'local-agent-host:ahp-automation:/host-weekdays';
				const automation = store.getAutomation(id)!;
				if (day === '1-6' || foreignTimeZone) {
					// Presets cannot express this day field or preserve a foreign zone, so the cron editor must round trip both.
					await store.updateAutomation(id, { name: 'Renamed' });
					const update = connection.dispatched.at(-1)?.action;
					assert.deepStrictEqual({
						schedule: automation.schedule, canUpdate: store.canUpdateAutomation(id),
						triggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
					}, {
						schedule: {
							interval: 'cron', cronExpression: `30 9 * * ${day}`, cronTimeZone: timeZone,
							scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0,
						},
						canUpdate: true,
						triggers,
					});
				} else {
					await store.updateAutomation(id, { name: 'Renamed' });
					const update = connection.dispatched.at(-1)?.action;
					assert.deepStrictEqual({
						schedule: automation.schedule, canUpdate: store.canUpdateAutomation(id),
						triggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
					}, {
						schedule: { interval: 'weekdays', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
						canUpdate: true,
						triggers,
					});
				}
			});
		}
	}

	for (const variant of ['omitted policy', 'skip policy', 'companion schedule', 'companion event']) {
		// `1-6` has no preset, so it exercises the cron editor's own trigger-loss guard rather than the weekdays one.
		for (const { shape, expression, projected } of [
			{ shape: 'hourly', expression: '15 * * * *', projected: { interval: 'hourly' as const, scheduleHour: 0, scheduleMinute: 15, scheduleDay: 0 } },
			{ shape: 'daily', expression: '30 9 * * *', projected: { interval: 'daily' as const, scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 } },
			{ shape: 'weekly', expression: '45 14 * * SUN', projected: { interval: 'weekly' as const, scheduleHour: 14, scheduleMinute: 45, scheduleDay: 0 } },
			{ shape: 'weekdays', expression: '30 9 * * MON-FRI', projected: { interval: 'weekdays' as const, scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 } },
			{ shape: 'cron', expression: '  30 9 * * 1-6  ', projected: undefined },
		]) {
			test(`preserves ${shape} trigger semantics with ${variant}`, async () => {
				const connection = disposables.add(new TestAutomationConnection());
				const storage = disposables.add(new InMemoryStorageService());
				const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
				const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
				const triggers: AutomationEntry['definition']['triggers'] = [{
					id: 'host-weekdays', kind: AutomationTriggerKind.Schedule,
					schedule: { expression, timeZone },
					...(variant === 'skip policy' ? { misfirePolicy: AutomationMisfirePolicy.Skip } : {}),
				}];
				if (variant === 'companion schedule') {
					triggers.push({ id: 'weekend', kind: AutomationTriggerKind.Schedule, schedule: { expression: '0 10 * * 6', timeZone } });
				} else if (variant === 'companion event') {
					triggers.unshift({ id: 'event', kind: AutomationTriggerKind.Event, type: 'host.event', title: 'Host event', events: [] });
				}
				const timestamp = new Date().toISOString();
				connection.setAutomation({
					resource: 'ahp-automation:/host-weekdays',
					definition: {
						title: 'Host weekdays', message: { text: 'Review changes.', origin: { kind: MessageKind.Automation } },
						session: { provider: 'mock' }, enabled: true, triggers,
					},
					runs: [],
					operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
					createdAt: timestamp, modifiedAt: timestamp,
				});
				const id = 'local-agent-host:ahp-automation:/host-weekdays';
				if (variant === 'omitted policy') {
					const updated = await store.updateAutomation(id, { name: 'Renamed' });
					const update = connection.dispatched.at(-1)?.action;
					assert.deepStrictEqual({
						schedule: updated.schedule,
						triggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
					}, {
						schedule: projected ?? { interval: 'cron', cronExpression: expression, cronTimeZone: timeZone, scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
						triggers,
					});
					for (const disableConditions of [
						[{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
						[],
					]) {
						const updated = await store.updateAutomation(id, { disableConditions });
						const update = connection.dispatched.at(-1)?.action;
						assert.deepStrictEqual({
							triggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
							conditions: updated.disableConditions,
						}, { triggers, conditions: disableConditions });
					}
				} else {
					// Saving replaces every trigger, so anything the editor cannot faithfully rewrite must stay read-only.
					const automation = store.getAutomation(id)!;
					await assert.rejects(store.updateAutomation(id, { name: 'Renamed' }), /cannot be edited in VS Code/);
					await assert.rejects(store.updateAutomationIfUnchanged(id, { enabled: false }, automation), /cannot be edited in VS Code/);
					assert.deepStrictEqual({
						schedule: automation.schedule, canUpdate: store.canUpdateAutomation(id),
						dispatched: connection.dispatched, automation: store.getAutomation(id),
					}, {
						schedule: { interval: 'custom', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
						canUpdate: false, dispatched: [], automation,
					});
				}
			});
		}
	}

	test('projects canonical schedules in other time zones as editable cron without changing triggers', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		const timeZone = ['UTC', 'America/New_York', 'Asia/Tokyo'].find(timeZone => timeZone !== localTimeZone)!;
		for (const [index, expression] of ['15 * * * *', '30 9 * * *', '45 14 * * SUN', '0 8 * * MON-FRI'].entries()) {
			const triggers: AutomationEntry['definition']['triggers'] = [{
				id: `host-${index}`,
				kind: AutomationTriggerKind.Schedule,
				schedule: { expression, timeZone },
				misfirePolicy: AutomationMisfirePolicy.RunOnce,
			}];
			const timestamp = new Date().toISOString();
			connection.setAutomation({
				resource: `ahp-automation:/host-${index}`,
				definition: {
					title: `Host ${index}`,
					message: { text: 'Review changes.', origin: { kind: MessageKind.Automation } },
					session: { provider: 'mock' },
					enabled: true,
					triggers,
				},
				runs: [],
				operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
				createdAt: timestamp,
				modifiedAt: timestamp,
			});
			const id = `local-agent-host:ahp-automation:/host-${index}`;
			const automation = store.getAutomation(id)!;
			await store.updateAutomation(id, { name: 'Renamed' });
			const update = connection.dispatched.at(-1)?.action;
			assert.deepStrictEqual({
				schedule: automation.schedule,
				readOnlyReason: automation.readOnlyReason,
				canUpdate: store.canUpdateAutomation(id),
				canRun: store.canRunAutomation(id),
				canDelete: store.canDeleteAutomation(id),
				triggers: update?.type === ActionType.AutomationUpdateRequested ? update.changes.triggers : undefined,
				name: store.getAutomation(id)?.name,
			}, {
				schedule: { interval: 'cron', cronExpression: expression, cronTimeZone: timeZone, scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				readOnlyReason: undefined,
				canUpdate: true,
				canRun: true,
				canDelete: true,
				triggers,
				name: 'Renamed',
			});
			connection.dispatched.length = 0;
		}
	});

	test('canonicalizes irrelevant schedule fields when updating an interval', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Scheduled review',
			prompt: 'Review changes.',
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});

		const updated = await store.updateAutomation(automation.id, {
			schedule: { interval: 'manual', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 1 },
		});

		assert.deepStrictEqual(updated.schedule, {
			interval: 'manual',
			scheduleHour: 0,
			scheduleMinute: 0,
			scheduleDay: 0,
		});
	});

	test('maps remote workspace and model identifiers at the AHP boundary', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('remote-agent-host', connection, {
			toHost: resource => URI.file(resource.path),
			fromHost: resource => URI.from({ scheme: 'client', path: resource.path }),
			resourceSchemeForProvider: provider => `remote-test-${provider}`,
			providerForSessionScheme: scheme => scheme === 'ahp-session' ? 'mock' : scheme,
		}, new NullLogService(), storage, activeClientService));

		const automation = await store.createAutomation({
			name: 'Remote',
			prompt: 'Review.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			modelId: 'remote-test-mock:auto',
			target: {
				kind: 'workspace',
				folderUri: URI.parse('client:/workspace'),
				providerId: 'remote-agent-host',
				sessionTypeId: 'mock',
				isolation: { kind: 'default' },
			},
		});
		const create = connection.dispatched[0].action;
		const claim = await store.runAutomation(automation.id);
		assert.strictEqual(claim.kind, 'dispatched');
		void claim.whenCompleted.catch(() => { });

		assert.deepStrictEqual({
			hostDirectory: create.type === ActionType.AutomationCreateRequested ? create.definition.session.workingDirectories : undefined,
			hostModel: create.type === ActionType.AutomationCreateRequested ? create.definition.session.model?.id : undefined,
			clientDirectory: automation.target.kind === 'workspace' ? automation.target.folderUri.toString() : undefined,
			clientModel: automation.sessionTemplate?.modelId,
			clientSession: claim.run.sessionResource?.toString(),
		}, {
			hostDirectory: ['file:///workspace'],
			hostModel: 'auto',
			clientDirectory: 'client:/workspace',
			clientModel: 'remote-test-mock:auto',
			clientSession: 'remote-test-mock:/session',
		});
	});

	test('maps local Agent Host model identifiers to provider-native ids', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
			providerForResourceScheme: scheme => scheme.startsWith('agent-host-') ? scheme.slice('agent-host-'.length) : undefined,
		}, new NullLogService(), storage, activeClientService));

		const automation = await store.createAutomation({
			name: 'Local',
			prompt: 'Say hi.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			modelId: 'agent-host-copilotcli:auto',
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});
		const create = connection.dispatched[0].action;

		assert.deepStrictEqual({
			hostModel: create.type === ActionType.AutomationCreateRequested ? create.definition.session.model?.id : undefined,
			clientModel: automation.sessionTemplate?.modelId,
		}, {
			hostModel: 'auto',
			clientModel: 'agent-host-copilotcli:auto',
		});
	});

	test('clears an inherited model when the target authority changes', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
			providerForResourceScheme: scheme => scheme.startsWith('agent-host-') ? scheme.slice('agent-host-'.length) : undefined,
		}, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Retargeted',
			prompt: 'Say hi.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			modelId: 'agent-host-copilotcli:auto',
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});

		const updated = await store.updateAutomation(automation.id, {
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'claude' },
		});
		const update = connection.dispatched.at(-1)?.action;

		assert.deepStrictEqual({
			hostModel: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.model : undefined,
			clientModel: updated.sessionTemplate?.modelId,
		}, {
			hostModel: undefined,
			clientModel: undefined,
		});
	});

	test('normalizes a qualified model for the default provider without splitting native colons', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
			providerForResourceScheme: scheme => scheme.startsWith('agent-host-') ? scheme.slice('agent-host-'.length) : undefined,
		}, new NullLogService(), storage, activeClientService));
		const folderUri = URI.file('/workspace');

		const defaultProvider = await store.createAutomation({
			name: 'Default provider',
			prompt: 'Say hi.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			modelId: 'agent-host-copilotcli:auto',
			target: { kind: 'workspace', folderUri, providerId: 'local-agent-host', isolation: { kind: 'default' } },
		});
		const nativeColon = await store.createAutomation({
			name: 'Native colon',
			prompt: 'Say hi.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			modelId: 'openai/gpt-5:high',
			target: { kind: 'workspace', folderUri, providerId: 'local-agent-host', sessionTypeId: 'copilotcli', isolation: { kind: 'default' } },
		});
		const createActions = connection.dispatched
			.map(entry => entry.action)
			.filter(action => action.type === ActionType.AutomationCreateRequested);

		assert.deepStrictEqual({
			hostProviders: createActions.map(action => action.definition.session.provider),
			hostModels: createActions.map(action => action.definition.session.model?.id),
			clientModels: [defaultProvider.sessionTemplate?.modelId, nativeColon.sessionTemplate?.modelId],
		}, {
			hostProviders: ['copilotcli', 'copilotcli'],
			hostModels: ['auto', 'openai/gpt-5:high'],
			clientModels: ['agent-host-copilotcli:auto', 'agent-host-copilotcli:openai/gpt-5:high'],
		});
	});

	test('qualifies host-authored models and preserves definition-owned configuration on update', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
		}, new NullLogService(), storage, activeClientService));
		const timestamp = new Date().toISOString();

		connection.setAutomation({
			resource: 'ahp-automation:/host-authored',
			definition: {
				title: 'Host-authored',
				message: { text: 'Say hi.', origin: { kind: MessageKind.Automation } },
				session: {
					provider: 'codex',
					model: { id: 'auto' },
					config: {
						mode: 'plan',
						[SessionConfigKey.Permissions]: { allow: ['Shell(echo *)'], deny: [] },
						[SessionConfigKey.WorktreeBranchPrefix]: 'host-prefix/',
						[SessionConfigKey.WorktreeIncludeFiles]: ['host.json'],
						[SessionConfigKey.WorktreeSymlinkFolders]: ['node_modules/**'],
						[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'source ~/.bashrc' }],
						[SessionConfigKey.AgentMerge]: true,
					},
				},
				enabled: true,
				triggers: [],
			},
			runs: [{
				resource: 'ahp-automation-run:/host-authored-run',
				automation: 'ahp-automation:/host-authored',
				origin: { kind: AutomationRunOriginKind.Manual },
				lifecycle: {
					status: AutomationRunStatus.Completed,
					createdAt: timestamp,
					startedAt: timestamp,
					completedAt: timestamp,
				},
				primarySession: 'copilotcli:/host-authored-session',
				sessionCount: 1,
			}],
			operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
			createdAt: timestamp,
			modifiedAt: timestamp,
		});

		const projected = store.getAutomation('local-agent-host:ahp-automation:/host-authored');
		await store.updateAutomation('local-agent-host:ahp-automation:/host-authored', { enabled: false });
		const update = connection.dispatched.at(-1)?.action;

		assert.deepStrictEqual({
			sessionTemplate: projected?.sessionTemplate,
			sessionResource: store.runs.get()[0].sessionResource?.toString(),
			updatedConfig: update?.type === ActionType.AutomationUpdateRequested ? update.changes.session?.config : undefined,
		}, {
			sessionTemplate: {
				modelId: 'agent-host-codex:auto',
				config: { mode: 'plan' },
			},
			sessionResource: 'agent-host-copilotcli:/host-authored-session',
			updatedConfig: {
				mode: 'plan',
				[SessionConfigKey.Permissions]: { allow: ['Shell(echo *)'], deny: [] },
				[SessionConfigKey.WorktreeBranchPrefix]: 'host-prefix/',
				[SessionConfigKey.WorktreeIncludeFiles]: ['host.json'],
				[SessionConfigKey.WorktreeSymlinkFolders]: ['node_modules/**'],
				[SessionConfigKey.AgentMerge]: true,
			},
		});
	});

	test('standard run resources use advertised session identity rather than the mutable definition provider', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const changed = disposables.add(new Emitter<void>());
		const resources = new ResourceMap<URI>();
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource, fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
			sessionResource: resource => resources.get(resource),
			onDidChangeSessionResolution: changed.event,
		}, new NullLogService(), disposables.add(new InMemoryStorageService()), activeClientService));
		const timestamp = new Date().toISOString();
		const backend = URI.parse('ahp-session:/historical-run');
		const definition: AutomationEntry = {
			resource: 'ahp-automation:/changed-provider',
			definition: {
				title: 'Changed provider', enabled: true, triggers: [],
				message: { text: 'Run', origin: { kind: MessageKind.Automation } },
				session: { provider: 'claude' },
			},
			runs: [{
				resource: 'ahp-automation-run:/historical', automation: 'ahp-automation:/changed-provider',
				origin: { kind: AutomationRunOriginKind.Manual }, primarySession: backend.toString(), sessionCount: 1,
				lifecycle: { status: AutomationRunStatus.Completed, createdAt: timestamp, startedAt: timestamp, completedAt: timestamp },
			}],
			operations: [], createdAt: timestamp, modifiedAt: timestamp,
		};
		connection.setAutomation(definition);
		const observed: (string | undefined)[] = [];
		disposables.add(autorun(reader => observed.push(store.runs.read(reader)[0]?.sessionResource?.toString())));
		resources.set(backend, URI.parse('agent-host-codex:/historical-run'));
		changed.fire();
		connection.setAutomation({ ...definition, definition: { ...definition.definition, session: { provider: 'copilotcli' } } });
		assert.deepStrictEqual(observed, [undefined, 'agent-host-codex:/historical-run', 'agent-host-codex:/historical-run']);
	});

	test('uses per-automation operations as the client authority', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Restricted',
			prompt: 'Review.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});
		const create = connection.dispatched[0].action;
		assert.strictEqual(create.type, ActionType.AutomationCreateRequested);
		connection.setOperations(create.resource, [AutomationOperation.Update]);

		await assert.rejects(store.deleteAutomation(automation.id), /operation 'remove' is not available/);

		assert.deepStrictEqual({
			canRun: store.canRunAutomation(automation.id),
			canUpdate: store.canUpdateAutomation(automation.id),
			canDelete: store.canDeleteAutomation(automation.id),
		}, {
			canRun: false,
			canUpdate: true,
			canDelete: false,
		});
	});

	for (const backend of ['ahp-session:/new-run', 'custom-session://host/opaque/run?version=2']) {
		for (const completeBeforeResolution of [false, true]) {
			test(`manual dispatch waits for ${backend} identity ${completeBeforeResolution ? 'after completion' : 'while running'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const changed = disposables.add(new Emitter<void>());
				const resources = new ResourceMap<URI>();
				const { store } = reconnectable(true, activeClientService, {
					toHost: resource => resource, fromHost: resource => resource,
					resourceSchemeForProvider: provider => `agent-host-${provider}`,
					sessionResource: resource => resources.get(resource),
					onDidChangeSessionResolution: changed.event,
				});
				const connection = disposables.add(new TestAutomationConnection());
				connection.runPrimarySession = backend;
				store.setConnection(connection);
				const automation = await store.createAutomation(createOptions());
				const dispatched = store.runAutomation(automation.id);
				let settled = false;
				void dispatched.then(() => settled = true);
				await connection.runRequested.p;
				await timeout(31_000);
				const settledWhileRunning = settled;
				if (completeBeforeResolution) {
					connection.completeRun(connection.lastRunResource);
					await timeout(0);
				}
				const settledBeforeResolution = settled;
				const sessionResource = URI.parse('agent-host-copilotcli:/advertised-session');
				resources.set(URI.parse(backend), sessionResource);
				changed.fire();
				const result = await dispatched;
				assert.strictEqual(result.kind, 'dispatched');
				const hasResolutionListener = changed.hasListeners();
				connection.completeRun(connection.lastRunResource);
				await result.whenCompleted;
				assert.deepStrictEqual({
					settledWhileRunning, settledBeforeResolution, hasResolutionListener,
					sessionResource: result.run.sessionResource?.toString(),
					status: result.run.status,
				}, {
					settledWhileRunning: false, settledBeforeResolution: false, hasResolutionListener: false,
					sessionResource: sessionResource.toString(),
					status: completeBeforeResolution ? 'completed' : 'running',
				});
			}));
		}
	}

	for (const outcome of ['cancel', 'disconnect', 'catalogue error', 'unresolved completed session'] as const) {
		test(`cleans up manual session resolution on ${outcome}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const changed = disposables.add(new Emitter<void>());
			const { store } = reconnectable(true, activeClientService, {
				toHost: resource => resource, fromHost: resource => resource,
				resourceSchemeForProvider: provider => `agent-host-${provider}`,
				sessionResource: () => undefined,
				onDidChangeSessionResolution: changed.event,
			});
			const connection = disposables.add(new TestAutomationConnection());
			connection.runPrimarySession = 'ahp-session:/unresolved';
			store.setConnection(connection);
			const automation = await store.createAutomation(createOptions());
			const cancellation = disposables.add(new CancellationTokenSource());
			const dispatched = store.runAutomation(automation.id, cancellation.token);
			const observed = dispatched.then(result => result.kind, error => error.message);
			await connection.runRequested.p;
			await timeout(0);
			switch (outcome) {
				case 'cancel':
					cancellation.cancel();
					break;
				case 'disconnect':
					store.clearConnection();
					break;
				case 'catalogue error':
					connection.setCatalogError(new Error('Catalogue disconnected'));
					break;
				case 'unresolved completed session':
					connection.completeRun(connection.lastRunResource);
					await timeout(30_000);
					break;
			}
			assert.deepStrictEqual({
				result: await observed,
				hasResolutionListener: changed.hasListeners(),
				cancellations: connection.dispatched.filter(({ action }) => action.type === ActionType.AutomationRunCancelRequested).length,
			}, {
				result: outcome === 'cancel' ? 'dispatched' : outcome === 'disconnect' ? 'Canceled'
					: outcome === 'catalogue error' ? 'Catalogue disconnected' : 'Timed out waiting for authoritative Automation state after 30000ms.',
				hasResolutionListener: false,
				cancellations: outcome === 'cancel' ? 1 : 0,
			});
		}));
	}

	test('an update-only authority edits existing definitions without permitting creation', async () => {
		const { store } = reconnectable();
		const connection = disposables.add(new TestAutomationConnection());
		connection.setAutomation({
			resource: 'ahp-automation:/existing',
			definition: {
				title: 'Existing',
				message: { text: 'Review.', origin: { kind: MessageKind.Automation } },
				session: { provider: 'copilotcli' },
				enabled: false,
				triggers: [],
			},
			runs: [],
			operations: [AutomationOperation.Update],
			createdAt: '2026-01-01T00:00:00Z',
			modifiedAt: '2026-01-01T00:00:00Z',
		});
		connection.initializeResult.set({ ...connection.initializeResult.get()!, automations: {} }, undefined);
		store.setConnection(connection);
		const existing = store.automations.get()[0];
		const edited = await store.updateAutomationIfUnchanged(existing.id, { name: 'Renamed', schedule: { interval: 'daily', scheduleHour: 10, scheduleMinute: 0, scheduleDay: 0 } }, existing);
		await assert.rejects(store.createAutomation(createOptions()), /not ready to create/);
		assert.deepStrictEqual({
			canCreate: store.canCreateAutomation.get(),
			editKind: edited.kind,
			name: store.getAutomation(existing.id)?.name,
			schedule: store.getAutomation(existing.id)?.schedule,
			actions: connection.dispatched.map(({ action }) => action.type),
		}, {
			canCreate: false, editKind: 'updated', name: 'Renamed',
			schedule: { interval: 'daily', scheduleHour: 10, scheduleMinute: 0, scheduleDay: 0 },
			actions: [ActionType.AutomationUpdateRequested],
		});
	});

	test('dispatches run cancellation only when the capability is advertised', async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, undefined, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Cancelable',
			prompt: 'Review.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});

		const claim = await store.runAutomation(automation.id);
		assert.strictEqual(claim.kind, 'dispatched');
		claim.cancel?.();
		void claim.whenCompleted.catch(() => { });

		const cancellation = connection.dispatched.at(-1);
		assert.deepStrictEqual(cancellation, {
			channel: connection.lastRunResource,
			action: { type: ActionType.AutomationRunCancelRequested },
		});
	});

	for (const pauseAdmission of [false, true]) {
		test(`cancels a pending run ${pauseAdmission ? 'during admission' : 'after waiting more than 30 seconds for a session'} through the client stack`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { store } = reconnectable();
			const connection = disposables.add(new TestAutomationConnection());
			connection.runPrimarySession = undefined;
			const barrier = new DeferredPromise<void>();
			connection.runAdmissionBarrier = pauseAdmission ? barrier.p : undefined;
			store.setConnection(connection);
			const provider = upcastPartial<ISessionsProvider>({ id: 'host', label: 'Host', automations: store });
			const registry = new class extends mock<ISessionsProvidersService>() {
				override readonly onDidChangeProviders = Event.None;
				override getProviders() { return [provider]; }
				override getProvider<T extends ISessionsProvider>(id: string): T | undefined { return id === provider.id ? provider as T : undefined; }
			}();
			const service = disposables.add(new ProviderAutomationService(constObservable(true), registry));
			const errors: string[] = [];
			const runner = new AutomationRunner(service, registry, new NullLogService(), upcastPartial<INotificationService>({
				error: message => errors.push(String(message)),
			}));
			const automation = await service.createAutomation(createOptions());
			const cancellation = disposables.add(new CancellationTokenSource());
			const operation = runner.runOnce(automation, cancellation.token);
			await connection.runRequested.p;
			if (!pauseAdmission) {
				await timeout(31_000);
			}
			cancellation.cancel();
			await barrier.complete();
			const dispatch = await operation.whenDispatched;
			await operation.whenCompleted;
			assert.deepStrictEqual({
				kind: dispatch.kind,
				reason: dispatch.kind === 'notStarted' ? dispatch.reason : undefined,
				cancellations: connection.dispatched.filter(({ action }) => action.type === ActionType.AutomationRunCancelRequested).length,
				activeRun: store.getActiveRunFor(automation.id),
				errors,
			}, { kind: 'notStarted', reason: 'cancelled', cancellations: 1, activeRun: undefined, errors: [] });
		}));
	}

	test('does not time out an authority-dispatched run after 30 seconds', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const connection = new TestAutomationConnection();
		disposables.add(connection);
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('local-agent-host', connection, {
			toHost: resource => resource,
			fromHost: resource => resource,
			resourceSchemeForProvider: provider => `agent-host-${provider}`,
		}, new NullLogService(), storage, activeClientService));
		const automation = await store.createAutomation({
			name: 'Long-running',
			prompt: 'Review.',
			schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'mock' },
		});
		const claim = await store.runAutomation(automation.id);
		assert.strictEqual(claim.kind, 'dispatched');
		let settled = false;
		void claim.whenCompleted.finally(() => settled = true);

		await timeout(31_000);
		assert.strictEqual(settled, false);

		connection.completeRun(connection.lastRunResource);
		await claim.whenCompleted;
		assert.strictEqual(settled, true);
	}));

	test('scopes colliding catalogue and history identities to the concrete host for every operation', async () => {
		const resource = 'ahp-automation:/review';
		const timestamp = '2026-01-01T00:00:00Z';
		const entry: AutomationEntry = {
			resource,
			definition: {
				title: 'Local review',
				message: { text: 'Review local changes.', origin: { kind: MessageKind.Automation } },
				session: { provider: 'copilotcli' },
				enabled: true,
				triggers: [],
			},
			runs: [{
				resource: 'ahp-automation-run:/shared-run', automation: resource, origin: { kind: AutomationRunOriginKind.Manual },
				lifecycle: { status: AutomationRunStatus.Completed, createdAt: timestamp, startedAt: timestamp, completedAt: timestamp },
				sessionCount: 0,
			}],
			operations: [AutomationOperation.Update, AutomationOperation.Remove, AutomationOperation.Run],
			createdAt: timestamp,
			modifiedAt: timestamp,
		};
		const localConnection = disposables.add(new TestAutomationConnection());
		const remoteConnection = disposables.add(new TestAutomationConnection());
		localConnection.setAutomation(entry);
		localConnection.setAutomation({ ...entry, resource: 'ahp-automation:/nested/review', runs: [] });
		remoteConnection.setAutomation({ ...entry, definition: { ...entry.definition, title: 'Remote review' } });
		const storage = disposables.add(new InMemoryStorageService());
		const local = disposables.add(new AgentHostAutomationStore('local', localConnection, undefined, new NullLogService(), storage, activeClientService));
		const remote = disposables.add(new AgentHostAutomationStore('remote', remoteConnection, undefined, new NullLogService(), storage, activeClientService));
		const providers = [
			upcastPartial<ISessionsProvider>({ id: 'local', automations: local }),
			upcastPartial<ISessionsProvider>({ id: 'remote', automations: remote }),
		];
		const service = disposables.add(new ProviderAutomationService(constObservable(true), upcastPartial<ISessionsProvidersService>({
			onDidChangeProviders: Event.None,
			getProviders: () => providers,
		})));
		const remoteAutomation = service.automations.get().find(automation => automation.target.providerId === 'remote')!;
		await service.updateAutomation(remoteAutomation.id, { name: 'Updated remote' });
		const expected = service.getAutomation(remoteAutomation.id)!;
		await service.updateAutomationIfUnchanged(expected.id, { prompt: 'Updated remote prompt' }, expected);
		const dispatched = await service.runAutomation(remoteAutomation.id);
		assert.strictEqual(dispatched.kind, 'dispatched');
		const activeRun = service.getActiveRunFor(remoteAutomation.id);
		remoteConnection.completeRun(remoteConnection.lastRunResource);
		await dispatched.whenCompleted;
		const catalogueIds = service.automations.get().map(automation => automation.id);
		const localHistory = service.runsFor('local:ahp-automation:/review').get().map(run => run.id);
		const remoteHistory = service.runsFor(remoteAutomation.id).get().map(run => run.id);
		await service.deleteAutomation(remoteAutomation.id);
		await service.updateAutomation('local:ahp-automation:/nested/review', { enabled: false });

		assert.deepStrictEqual({
			catalogueIds,
			localHistory,
			remoteHistory,
			activeAutomation: activeRun?.automationId,
			localRequests: localConnection.runRequests,
			remoteRequests: remoteConnection.runRequests,
			localMutations: localConnection.dispatched.map(({ action }) => action.type === ActionType.AutomationUpdateRequested ? action.resource : action.type),
			remoteMutations: remoteConnection.dispatched.map(({ action }) => action.type),
			remaining: service.automations.get().map(automation => automation.id),
		}, {
			catalogueIds: ['local:ahp-automation:/review', 'local:ahp-automation:/nested/review', 'remote:ahp-automation:/review'],
			localHistory: ['local:ahp-automation-run:/shared-run'],
			remoteHistory: [dispatched.run.id, 'remote:ahp-automation-run:/shared-run'],
			activeAutomation: remoteAutomation.id,
			localRequests: [],
			remoteRequests: [resource],
			localMutations: ['ahp-automation:/nested/review'],
			remoteMutations: [ActionType.AutomationUpdateRequested, ActionType.AutomationUpdateRequested, ActionType.AutomationRemoved],
			remaining: ['local:ahp-automation:/review', 'local:ahp-automation:/nested/review'],
		});
	});

	test('runsFor does not notify observers of automation B when automation A runs update, while preserving updates to B', async () => {
		const connection = disposables.add(new TestAutomationConnection());
		const storage = disposables.add(new InMemoryStorageService());
		const store = disposables.add(new AgentHostAutomationStore('host', connection, undefined, new NullLogService(), storage, activeClientService));

		const autoA = await store.createAutomation({ ...createOptions(), name: 'Automation A' });
		const autoB = await store.createAutomation({ ...createOptions(), name: 'Automation B' });
		const runB = await store.runAutomation(autoB.id);
		assert.strictEqual(runB.kind, 'dispatched');
		const runBResource = connection.lastRunResource;

		let notificationsA = 0;
		let notificationsB = 0;
		let observedBStatuses: string[] = [];
		let canRunBHistory: boolean[] = [];
		disposables.add(autorun(reader => {
			store.runsFor(autoA.id).read(reader);
			notificationsA++;
		}));
		disposables.add(autorun(reader => {
			observedBStatuses = store.runsFor(autoB.id).read(reader).map(run => run.status);
			notificationsB++;
		}));
		disposables.add(autorun(reader => {
			store.automations.read(reader);
			canRunBHistory.push(store.canRunAutomation(autoB.id));
		}));
		assert.ok(store.runsFor(autoB.id).get()[0]?.sessionResource);
		assert.deepStrictEqual({ notificationsA, notificationsB, observedBStatuses }, { notificationsA: 1, notificationsB: 1, observedBStatuses: ['running'] });

		// Starting and completing a run on automation A must not notify observers of runsFor(B), even when B's run has a URI sessionResource.
		const runA = await store.runAutomation(autoA.id);
		assert.strictEqual(runA.kind, 'dispatched');
		connection.completeRun(connection.lastRunResource);
		await runA.whenCompleted;
		assert.strictEqual(notificationsB, 1);
		assert.ok(notificationsA > 1);

		// Completing automation B's run must notify observers of runsFor(B).
		connection.completeRun(runBResource);
		await runB.whenCompleted;
		assert.deepStrictEqual({ notificationsB, observedBStatuses }, { notificationsB: 2, observedBStatuses: ['completed'] });

		// Operations changes on non-empty automations must still invalidate automations observers for capability queries.
		canRunBHistory = [];
		const autoBResource = autoB.id.slice('host:'.length);
		connection.setOperations(autoBResource, [AutomationOperation.Update, AutomationOperation.Remove]);
		assert.deepStrictEqual(canRunBHistory, [false]);
	});

	test('ReconnectableAgentHostAutomationStore deduplicates empty transitions and cross-automation runsFor updates', async () => {
		const { store } = reconnectable();
		let automationNotifications = 0;
		let runNotifications = 0;
		disposables.add(autorun(reader => {
			store.automations.read(reader);
			automationNotifications++;
		}));
		disposables.add(autorun(reader => {
			store.runs.read(reader);
			runNotifications++;
		}));
		assert.deepStrictEqual({ automationNotifications, runNotifications }, { automationNotifications: 1, runNotifications: 1 });

		// Connecting to an empty host and disconnecting must not spuriously re-emit [] -> [].
		const emptyConnection = disposables.add(new TestAutomationConnection());
		store.setConnection(emptyConnection);
		store.clearConnection();
		assert.deepStrictEqual({ automationNotifications, runNotifications }, { automationNotifications: 1, runNotifications: 1 });

		// With two automations connected, updating automation A's runs must not notify runsFor(B).
		const connection = disposables.add(new TestAutomationConnection());
		store.setConnection(connection);
		const autoA = await store.createAutomation({ ...createOptions(), name: 'Reconnect A' });
		const autoB = await store.createAutomation({ ...createOptions(), name: 'Reconnect B' });
		const runB = await store.runAutomation(autoB.id);
		assert.strictEqual(runB.kind, 'dispatched');
		const runBResource = connection.lastRunResource;

		let notificationsB = 0;
		let observedBStatuses: string[] = [];
		disposables.add(autorun(reader => {
			observedBStatuses = store.runsFor(autoB.id).read(reader).map(run => run.status);
			notificationsB++;
		}));
		assert.deepStrictEqual({ notificationsB, observedBStatuses }, { notificationsB: 1, observedBStatuses: ['running'] });

		const runA = await store.runAutomation(autoA.id);
		assert.strictEqual(runA.kind, 'dispatched');
		connection.completeRun(connection.lastRunResource);
		await runA.whenCompleted;
		assert.strictEqual(notificationsB, 1);

		connection.completeRun(runBResource);
		await runB.whenCompleted;
		assert.deepStrictEqual({ notificationsB, observedBStatuses }, { notificationsB: 2, observedBStatuses: ['completed'] });
	});
});
