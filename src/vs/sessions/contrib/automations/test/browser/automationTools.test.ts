/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfirmationOptionKind, MessageKind, MessageAttachmentKind } from '../../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY, COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY, IManagedSettingsService, NullManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { AutomationTarget, IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationRunDispatch, IAutomationRunner, IAutomationRunOperation } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { type AutomationCatalogueState, AutomationMutationGuard, AutomationMutationUncertainError, AutomationSessionTemplateAuthorityError, AutomationUnavailableError, IAutomationProviderConfiguration, IAutomationService, ICreateAutomationOptions, IDeleteAutomationOptions, IGuardedAutomationUpdateResult, IUpdateAutomationOptions } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { resetShownWarnings } from '../../../../../workbench/contrib/chat/common/chatPermissionWarnings.js';
import { IToolImpl, IToolInvocation, IToolResult, ToolProgress } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IPendingScheduledChatRequest, IScheduledChatsService, IScheduledChatRequestOptions, ScheduledChatSubmission } from '../../../../../workbench/contrib/sessions/browser/scheduledChatsService.js';
import { IChat, ISession, ISessionType, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { IProviderSessionType, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsProvider, ISessionsProviderAutomations } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ConfigureAutomationTool, ConfigureAutomationToolId, DeleteAutomationTool, DeleteAutomationToolId, ListAutomationsTool, ListAutomationsToolId, RunAutomationTool, RunAutomationToolId } from '../../../../../workbench/contrib/sessions/browser/automations/automationTools.js';
import { TestDataTelemetryService } from '../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { AutomationRunner } from '../../../../../workbench/contrib/sessions/browser/automations/automationRunner.js';

const FOLDER = URI.parse('file:///workspace');
const SESSION_RESOURCE = URI.parse('agent-session://local/session');
const CHAT_RESOURCE = URI.parse('agent-chat://local/chat');
const NOW = '2026-01-01T00:00:00.000Z';
const progress: ToolProgress = { report: () => { } };

function createConfigureAutomationTool(
	automationService: IAutomationService,
	sessionsManagementService: ISessionsManagementService,
	configurationService: TestConfigurationService,
	telemetryService: ITelemetryService = NullTelemetryService,
	scheduledChatsService: IScheduledChatsService = new FakeScheduledChatsService(automationService),
	dialogService = new TestDialogService(),
	managedSettingsService: IManagedSettingsService = new NullManagedSettingsService(),
): ConfigureAutomationTool {
	return new ConfigureAutomationTool(automationService, sessionsManagementService, configurationService, telemetryService, scheduledChatsService,
		dialogService, upcastPartial<IStorageService>({ getBoolean: () => false }), managedSettingsService);
}

class FakeScheduledChatsService extends mock<IScheduledChatsService>() {
	override readonly enabled = observableValue(this, true);
	readonly operations: string[] = [];
	private readonly accepted = new Map<string, IAutomationDescriptor>();

	constructor(private readonly automations: IAutomationService) { super(); }

	override getPendingRequests(): readonly IPendingScheduledChatRequest[] { return []; }

	override hasRequest(operationId: string): boolean { return this.operations.includes(operationId); }

	override async scheduleRequest(options: IScheduledChatRequestOptions, operationId: string, guard?: AutomationMutationGuard, captureTemplate?: () => Promise<IScheduledChatRequestOptions['sessionTemplate']>): Promise<ScheduledChatSubmission> {
		const existing = this.accepted.get(operationId);
		if (existing) {
			return { status: 'accepted', automation: existing };
		}
		if (captureTemplate) {
			options = { ...options, sessionTemplate: await captureTemplate() };
		}
		guard?.();
		this.operations.push(operationId);
		const automation = await this.automations.createAutomation({ ...options, purpose: 'scheduledChat' });
		this.accepted.set(operationId, automation);
		return { status: 'accepted', automation };
	}

	override updateRequest(automation: IAutomationDescriptor, patch: IUpdateAutomationOptions, guard?: AutomationMutationGuard) {
		guard?.();
		return this.automations.updateAutomationIfUnchanged(automation.id, patch, automation, guard);
	}
}

function createAutomation(overrides?: Partial<IAutomationDescriptor>): IAutomationDescriptor {
	return {
		id: 'automation-1',
		name: 'Daily review',
		prompt: 'Review the repository',
		schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
		target: {
			kind: 'workspace',
			folderUri: FOLDER,
			providerId: 'local-agent-host',
			sessionTypeId: 'copilot',
			isolation: { kind: 'default' },
		},
		modelId: 'gpt-test',
		mode: 'agent',
		permissionLevel: 'default',
		enabled: true,
		createdAt: NOW,
		updatedAt: NOW,
		nextRunAt: '2026-01-02T09:00:00.000Z',
		...overrides,
	};
}

class FakeAutomationService extends mock<IAutomationService>() {
	override readonly availableProviders = observableValue(this, [{ id: 'local-agent-host', label: 'Local', supportsOneTimeAutomation: true, supportsExistingChatAutomation: true }]);
	override readonly catalogueState = observableValue<AutomationCatalogueState>(this, 'ready');
	override readonly automations = observableValue<readonly IAutomationDescriptor[]>(this, []);
	override readonly runs = observableValue<readonly IAutomationRun[]>(this, []);
	readonly created: ICreateAutomationOptions[] = [];
	readonly updated: Array<{ readonly id: string; readonly patch: IUpdateAutomationOptions }> = [];
	readonly deleted: string[] = [];
	available = true;
	creationAllowed = true;
	updatesAllowed = true;
	configuration: IAutomationProviderConfiguration | undefined;
	override getProviderConfiguration() { return this.configuration; }

	override canCreateAutomation(): boolean { return this.available && this.creationAllowed; }
	override canRunAutomation(): boolean { return this.available; }
	override canUpdateAutomation(): boolean { return this.available && this.updatesAllowed; }
	override canDeleteAutomation(): boolean { return this.available; }

	constructor(automations: readonly IAutomationDescriptor[] = []) {
		super();
		this.automations.set(automations, undefined);
	}

	override getAutomation(id: string): IAutomationDescriptor | undefined {
		return this.automations.get().find(automation => automation.id === id);
	}

	override runsFor(automationId: string) {
		return constObservable(this.runs.get().filter(run => run.automationId === automationId));
	}

	override getActiveRunFor(automationId: string): IAutomationRun | undefined {
		return this.runs.get().find(run => run.automationId === automationId && (run.status === 'pending' || run.status === 'running'));
	}

	addRun(run: IAutomationRun): void {
		this.runs.set([run, ...this.runs.get()], undefined);
	}

	override async createAutomation(options: ICreateAutomationOptions): Promise<IAutomationDescriptor> {
		this.created.push(options);
		return {
			...options,
			id: 'created-automation',
			enabled: options.enabled ?? true,
			createdAt: NOW,
			updatedAt: NOW,
		};
	}

	override async updateAutomation(id: string, patch: IUpdateAutomationOptions): Promise<IAutomationDescriptor> {
		this.updated.push({ id, patch });
		const existing = this.getAutomation(id);
		assert.ok(existing);
		const updated = {
			...existing,
			name: patch.name ?? existing.name,
			prompt: patch.prompt ?? existing.prompt,
			request: patch.request ?? existing.request,
			schedule: patch.schedule ?? existing.schedule,
			target: patch.target ?? existing.target,
			sessionTemplate: patch.sessionTemplate === null ? undefined : patch.sessionTemplate ?? existing.sessionTemplate,
			modelId: patch.modelId === null ? undefined : patch.modelId ?? existing.modelId,
			mode: patch.mode === null ? undefined : patch.mode ?? existing.mode,
			permissionLevel: patch.permissionLevel === null ? undefined : patch.permissionLevel ?? existing.permissionLevel,
			enabled: patch.enabled ?? existing.enabled,
			disableConditions: patch.disableConditions ?? existing.disableConditions,
			updatedAt: NOW,
		};
		return updated;
	}

	override async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor): Promise<IGuardedAutomationUpdateResult> {
		const current = this.getAutomation(id);
		if (!current || editableAutomationKey(current) !== editableAutomationKey(expected)) {
			return { kind: 'conflict', current };
		}
		return { kind: 'updated', automation: await this.updateAutomation(id, patch) };
	}

	override async deleteAutomation(id: string): Promise<void> {
		this.deleted.push(id);
		this.automations.set(this.automations.get().filter(automation => automation.id !== id), undefined);
	}
}

class RecordingAutomationRunner extends mock<IAutomationRunner>() {
	readonly calls: Array<{
		readonly automationId: string;
		readonly cancelled: boolean;
	}> = [];
	readonly tokens: CancellationToken[] = [];
	whenDispatched: Promise<void> = Promise.resolve();
	whenCompleted: Promise<void> = Promise.resolve();
	runStatus: IAutomationRun['status'] = 'running';
	/** When set, dispatch reports this outcome instead of starting a session. */
	notStarted: (IAutomationRunDispatch & { kind: 'notStarted' }) | undefined;

	constructor(private readonly automationService: FakeAutomationService) {
		super();
	}

	override runOnce(automation: IAutomationDescriptor, token: CancellationToken = CancellationToken.None): IAutomationRunOperation {
		this.calls.push({
			automationId: automation.id,
			cancelled: token.isCancellationRequested,
		});
		this.tokens.push(token);
		const whenDispatched = this.whenDispatched.then<IAutomationRunDispatch>(() => {
			// Mirrors the real runner: the atomic claim decides who gets to dispatch.
			const activeRun = this.automationService.getActiveRunFor(automation.id);
			if (activeRun) {
				return { kind: 'alreadyRunning', activeRun };
			}
			if (this.notStarted) {
				return this.notStarted;
			}
			const sessionResource = SESSION_RESOURCE;
			const run: IAutomationRun = {
				id: 'run-1',
				automationId: automation.id,
				status: this.runStatus,
				trigger: 'manual',
				sessionResource,
				startedAt: NOW,
			};
			this.automationService.addRun(run);
			return { kind: 'started', run, sessionResource };
		});
		return {
			whenDispatched,
			whenCompleted: Promise.all([whenDispatched, this.whenCompleted]).then(() => undefined),
		};
	}
}

function editableAutomationKey(automation: IAutomationDescriptor): string {
	return JSON.stringify({
		name: automation.name,
		prompt: automation.prompt,
		schedule: automation.schedule,
		target: automation.target.kind === 'workspace'
			? { ...automation.target, folderUri: automation.target.folderUri.toString() }
			: automation.target,
		sessionTemplate: automation.sessionTemplate,
		modelId: automation.modelId,
		mode: automation.mode,
		permissionLevel: automation.permissionLevel,
		disableConditions: automation.disableConditions,
		enabled: automation.enabled,
	});
}

class FakeSessionsManagementService extends mock<ISessionsManagementService>() {
	beforeGetFolderSessionTypes: (() => void) | undefined;

	constructor(
		private readonly session: ISession | undefined,
		private readonly resolveFromChatResource = false,
		private readonly folderSessionTypes: readonly IProviderSessionType[] = [],
		private readonly quickChatSessionTypes: readonly IProviderSessionType[] = [],
	) {
		super();
	}

	override getSession(): ISession | undefined {
		return this.resolveFromChatResource ? undefined : this.session;
	}

	override getSessionForChatResource(): { session: ISession; chat: IChat } | undefined {
		return this.resolveFromChatResource && this.session
			? { session: this.session, chat: upcastPartial<IChat>({ resource: CHAT_RESOURCE }) }
			: undefined;
	}

	override getSessionTypesForFolder(): IProviderSessionType[] {
		this.beforeGetFolderSessionTypes?.();
		return [...this.folderSessionTypes];
	}

	override getQuickChatSessionTypes(): IProviderSessionType[] {
		return [...this.quickChatSessionTypes];
	}

	override async getAutomationSessionConfiguration() {
		return { sessionTemplate: { modelId: 'captured-model', config: { permission: 'default' } }, isolationMode: 'workspace' as const };
	}
}

function createConfigurationService(enabled = true): TestConfigurationService {
	const configurationService = new TestConfigurationService();
	configurationService.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, enabled);
	return configurationService;
}

interface IListProviderOptions {
	readonly enabled?: boolean;
	readonly id: string;
	readonly label?: string;
	readonly state?: AutomationCatalogueState;
	readonly canCreateAutomation?: boolean;
	readonly unavailableReason?: string;
	readonly automations?: readonly IAutomationDescriptor[];
}

function createListAutomationsTool(
	automationService: FakeAutomationService,
	configurationService: TestConfigurationService,
	providerOptions: readonly IListProviderOptions[] = [{
		id: 'local-agent-host',
		label: 'Local Agent Host',
		state: automationService.catalogueState.get(),
		canCreateAutomation: automationService.creationAllowed,
		automations: automationService.automations.get(),
	}],
): ListAutomationsTool {
	const providers = providerOptions.map(options => {
		const store = upcastPartial<ISessionsProviderAutomations>({
			enabled: constObservable(options.enabled ?? true),
			catalogueState: constObservable(options.state ?? 'ready'),
			canCreateAutomation: constObservable(options.canCreateAutomation ?? true),
			unavailableReason: constObservable(options.unavailableReason),
			automations: constObservable(options.automations ?? []),
		});
		return upcastPartial<ISessionsProvider>({
			id: options.id,
			label: options.label ?? options.id,
			automations: store,
		});
	});
	const sessionsProvidersService = upcastPartial<ISessionsProvidersService>({
		getProviders: () => providers,
	});
	return new ListAutomationsTool(automationService, configurationService, sessionsProvidersService, new FakeScheduledChatsService(automationService));
}

function createSession(options?: { readonly quickChat?: boolean; readonly workspace?: URI }): ISession {
	const workspace = options?.workspace === undefined
		? undefined
		: upcastPartial<ISessionWorkspace>({ uri: options.workspace });
	return upcastPartial<ISession>({
		resource: SESSION_RESOURCE,
		providerId: 'local-agent-host',
		sessionType: 'copilot',
		workspace: constObservable(workspace),
		isQuickChat: constObservable(options?.quickChat === true),
	});
}

function providerSessionType(providerId: string, sessionTypeId: string, supportsWorktreeConfiguration = false): IProviderSessionType {
	return {
		providerId,
		sessionType: upcastPartial<ISessionType>({ id: sessionTypeId, supportsWorktreeConfiguration }),
	};
}

async function invoke(tool: IToolImpl, parameters: Record<string, unknown>, sessionResource = SESSION_RESOURCE, token = CancellationToken.None, selectedCustomButton?: string, toolSpecificData?: IToolInvocation['toolSpecificData'], originatingChatResource?: URI): Promise<IToolResult> {
	return tool.invoke({
		callId: 'call-1',
		toolId: 'tool-1',
		parameters,
		context: { sessionResource },
		originatingChatResource,
		selectedCustomButton,
		toolSpecificData,
	}, async () => 0, progress, token);
}

function getText(result: IToolResult): string {
	const part = result.content[0];
	if (!part || part.kind !== 'text') {
		assert.fail('Expected a text tool result.');
	}
	return part.value;
}

suite('AutomationTools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('configureAutomation leaves approvals unchanged when the warning is declined', async () => {
		resetShownWarnings();
		const existing = createAutomation();
		const service = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ workspace: FOLDER })), createConfigurationService(),
			undefined, undefined, new TestDialogService(undefined, { result: false }));
		const create = await invoke(tool, {
			name: 'Daily review', prompt: 'Review changes', schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0 },
			permissionLevel: 'autoApprove',
		}, SESSION_RESOURCE);
		const update = await invoke(tool, {
			automationId: existing.id, sessionTemplate: { config: { approvalMode: 'allow-all' } },
		});
		assert.deepStrictEqual({
			outcomes: [create, update].map(result => JSON.parse(getText(result)).status),
			created: service.created,
			updated: service.updated,
		}, { outcomes: ['cancelled', 'cancelled'], created: [], updated: [] });
	});

	test('configureAutomation rejects an approval setting disabled by policy', async () => {
		const existing = createAutomation();
		const service = new FakeAutomationService([existing]);
		const managedSettings = upcastPartial<IManagedSettingsService>({
			getManagedSettingValue: key => key === COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY ? 'disable' : undefined,
		});

		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), createConfigurationService(),
			undefined, undefined, undefined, managedSettings);
		const result = await invoke(tool, { automationId: existing.id, sessionTemplate: { config: { autoApprove: 'autoApprove' } } });
		assert.deepStrictEqual({ error: result.toolResultError, updates: service.updated }, {
			error: 'The requested automation approval level is not available under your organization\'s policy.',
			updates: [],
		});
	});

	test('configureAutomation applies Assisted policy to legacy Copilot Autopilot approvals', async () => {
		const original = createAutomation();
		const existing = { ...original, target: { ...original.target, sessionTypeId: 'copilotcli' } };
		const service = new FakeAutomationService([existing]);
		const managedSettings = upcastPartial<IManagedSettingsService>({
			getManagedSettingValue: key => key === COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY ? true : undefined,
		});
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), createConfigurationService(),
			undefined, undefined, undefined, managedSettings);
		const errors = await Promise.all([
			{ permissionLevel: 'autopilot' },
			{ sessionTemplate: { config: { autoApprove: 'autopilot' } } },
		].map(async patch => !!(await invoke(tool, { automationId: existing.id, ...patch })).toolResultError));
		assert.deepStrictEqual({ errors, updates: service.updated }, { errors: [true, true], updates: [] });
	});

	test('cloud tool guidance covers consequences, current defaults and unsupported resets', () => {
		const service = new FakeAutomationService();
		const config = createConfigurationService();
		const description = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), config).getToolData().modelDescription!;
		const run = new RunAutomationTool(service, new RecordingAutomationRunner(service), config).getToolData().modelDescription!;
		assert.deepStrictEqual({
			scope: description.includes('user-owned') && description.includes('private or internal'),
			schedule: description.includes('"timeZone": "UTC"') && description.includes('"manual" removes'),
			enabled: description.includes('Creation defaults to enabled'),
			catalog: description.includes('ready provider catalog'),
			reset: description.includes('Cloud template reset (null)'),
			credits: description.includes('may consume credits'),
			local: run.includes('Local automations can run with scheduling disabled'),
			uncertain: run.includes('Do not repeat accepted or unknown'),
			runState: run.includes('inspect activeRun and historyState'),
			missingRun: run.includes('A missing activeRun does not prove an uncertain request failed'),
		}, { scope: true, schedule: true, enabled: true, catalog: true, reset: true, credits: true, local: true, uncertain: true, runState: true, missingRun: true });
	});

	test('UTC partial updates retain their timezone and explicit targets respect provider session types', async () => {
		const automation = createAutomation({ schedule: { interval: 'daily', timeZone: 'UTC', scheduleHour: 9, scheduleMinute: 15, scheduleDay: 1 } });
		const service = new FakeAutomationService([automation]);
		service.configuration = upcastPartial<IAutomationProviderConfiguration>({ sessionTypes: ['cloud'] });
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined, false, [providerSessionType('local-agent-host', 'copilot')]), createConfigurationService());
		await invoke(tool, { automationId: automation.id, schedule: { scheduleHour: 12 } });
		const blocked = await invoke(tool, { name: 'New', prompt: 'Review', schedule: { interval: 'manual' }, target: { kind: 'workspace', folderUri: FOLDER.toString(), providerId: 'local-agent-host', sessionTypeId: 'copilot' } });
		assert.deepStrictEqual({ patch: service.updated[0].patch, blocked: !!blocked.toolResultError, creates: service.created.length }, {
			patch: { schedule: { ...automation.schedule, scheduleHour: 12 } }, blocked: true, creates: 0,
		});
	});

	test('provider-neutral uncertain definition mutations preserve unknown outcomes instead of claiming success', async () => {
		const error = new AutomationMutationUncertainError('Provider outcome unknown');
		const automation = createAutomation();
		const service = new class extends FakeAutomationService {
			override async createAutomation(): Promise<IAutomationDescriptor> { throw error; }
			override async updateAutomationIfUnchanged(): Promise<IGuardedAutomationUpdateResult> { throw error; }
			override async deleteAutomation(): Promise<void> { throw error; }
		}([automation]);
		const config = createConfigurationService();
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ workspace: FOLDER })), config);
		const results = [
			await invoke(tool, { name: 'New', prompt: 'Review', schedule: { interval: 'manual' } }),
			await invoke(tool, { automationId: automation.id, name: 'Changed' }),
			await invoke(new DeleteAutomationTool(service, config), { automationId: automation.id }),
		];
		assert.deepStrictEqual(results.map(result => ({ text: JSON.parse(getText(result)), data: result.toolSpecificData })), [
			{ text: { status: 'unknown', message: error.message }, data: undefined },
			...[0, 1].map(() => ({ text: { status: 'unknown', message: error.message, automation: { id: automation.id, name: automation.name } }, data: undefined })),
		]);
	});

	test('listAutomations includes known active runs without changing providers or inventing runs', async () => {
		const automation = createAutomation();
		const service = new FakeAutomationService([automation]);
		service.addRun({ id: 'active', automationId: automation.id, status: 'running', trigger: 'manual', startedAt: NOW, sessionResource: SESSION_RESOURCE });
		const tool = createListAutomationsTool(service, createConfigurationService());
		const [running] = JSON.parse(getText(await invoke(tool, {})));
		service.runs.set([], undefined);
		const [idle] = JSON.parse(getText(await invoke(tool, {})));
		assert.deepStrictEqual({ active: running.automations[0].activeRun, idle: idle.automations[0].activeRun, history: running.historyState }, {
			active: { id: 'active', status: 'running', startedAt: NOW }, idle: undefined, history: undefined,
		});
	});

	test('AI-disabled invocations block all automation tools independently of context keys', async () => {
		const service = new FakeAutomationService();
		const config = createConfigurationService();
		await config.setUserConfiguration(ChatAIDisabledSettingId, true);
		const runner = new RecordingAutomationRunner(service);
		const tools = [createListAutomationsTool(service, config), createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), config), new RunAutomationTool(service, runner, config), new DeleteAutomationTool(service, config)];
		assert.deepStrictEqual(await Promise.all(tools.map(async tool => (await invoke(tool, {})).toolResultError)), Array(4).fill('Automations are disabled.'));
	});

	test('tool data is gated by AI and Automations context keys', () => {
		const automationService = new FakeAutomationService();
		const configurationService = createConfigurationService();
		const runData = new RunAutomationTool(
			automationService,
			new RecordingAutomationRunner(automationService),
			configurationService,
		).getToolData();
		const listData = createListAutomationsTool(automationService, configurationService).getToolData();
		const deleteData = new DeleteAutomationTool(automationService, configurationService).getToolData();
		const configureData = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			configurationService,
		).getToolData();

		const serialize = (tool: typeof listData) => tool.when?.serialize() ?? '';
		assert.deepStrictEqual([listData, configureData, runData, deleteData].map(tool => ({
			id: tool.id,
			referenceName: tool.toolReferenceName,
			aiEnabledGate: serialize(tool).includes(ChatContextKeys.enabled.key),
			automationsEnabledGate: serialize(tool).includes(`config.${CHAT_AUTOMATIONS_ENABLED_SETTING}`),
			runsInWorkspace: tool.runsInWorkspace,
		})), [
			{
				id: ListAutomationsToolId,
				referenceName: 'listAutomations',
				aiEnabledGate: true,
				automationsEnabledGate: true,
				runsInWorkspace: false,
			},
			{
				id: ConfigureAutomationToolId,
				referenceName: 'configureAutomation',
				aiEnabledGate: true,
				automationsEnabledGate: true,
				runsInWorkspace: false,
			},
			{
				id: RunAutomationToolId,
				referenceName: 'runAutomation',
				aiEnabledGate: true,
				automationsEnabledGate: true,
				runsInWorkspace: false,
			},
			{
				id: DeleteAutomationToolId,
				referenceName: 'deleteAutomation',
				aiEnabledGate: true,
				automationsEnabledGate: true,
				runsInWorkspace: false,
			},
		]);
	});

	test('configureAutomation tool data requires explicit creation intent', () => {
		const modelDescription = createConfigureAutomationTool(
			new FakeAutomationService(),
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		).getToolData().modelDescription ?? '';

		assert.deepStrictEqual({
			requiresExplicitAutomationIntent: modelDescription.includes('when the user explicitly asks for an automation'),
			allowsRecurringScheduleIntent: modelDescription.includes('a recurring prompt'),
			excludesMonitoringRequests: modelDescription.includes('Do not infer scheduling from requests merely to monitor, watch, follow, or keep something'),
			usesProviderTemplate: modelDescription.includes('Use "sessionTemplate" for provider-owned Model, Agent, Mode, Approvals'),
			rejectsMixedAliases: modelDescription.includes('Do not combine it with the legacy "modelId", "mode", or "permissionLevel" aliases'),
			preservesHostConditions: modelDescription.includes('Other host-owned conditions returned by listAutomations are read-only and remain unchanged.'),
		}, {
			requiresExplicitAutomationIntent: true,
			allowsRecurringScheduleIntent: true,
			excludesMonitoringRequests: true,
			usesProviderTemplate: true,
			rejectsMixedAliases: true,
			preservesHostConditions: true,
		});
	});

	test('listAutomations returns stable IDs and editable fields', async () => {
		const sessionTemplate = {
			modelId: 'gpt-test',
			agent: { uri: 'file:///agents/reviewer.agent.md' },
			config: {
				mode: 'agent',
				autoApprove: 'default',
				providerOption: { enabled: true },
			},
		};
		const disableConditions = [
			{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 },
			{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T00:00:00Z' },
		] as const;
		const automation = createAutomation({ sessionTemplate, disableConditions });
		const automationService = new FakeAutomationService([automation]);
		const tool = createListAutomationsTool(automationService, createConfigurationService());

		const result = await invoke(tool, {});

		assert.deepStrictEqual(JSON.parse(getText(result)), [{
			providerId: 'local-agent-host',
			providerLabel: 'Local Agent Host',
			state: 'ready',
			canCreateAutomation: true,
			automations: [{
				id: 'automation-1',
				name: 'Daily review',
				prompt: 'Review the repository',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
				target: {
					kind: 'workspace',
					folderUri: 'file:///workspace',
					providerId: 'local-agent-host',
					sessionTypeId: 'copilot',
					isolation: { kind: 'default' },
				},
				sessionTemplate,
				disableConditions,
				enabled: true,
				createdAt: NOW,
				updatedAt: NOW,
				lastRunAt: null,
				nextRunAt: '2026-01-02T09:00:00.000Z',
				availableOperations: ['run', 'update', 'delete'],
			}],
		}]);
	});

	test('listAutomations describes provider-scoped state and operations', () => {
		const description = createListAutomationsTool(new FakeAutomationService(), createConfigurationService()).getToolData().modelDescription ?? '';

		assert.deepStrictEqual({
			scopesState: description.includes('state applies only to that provider'),
			preservesOtherProviders: description.includes('never makes automations from another provider unavailable'),
			definesComplete: description.includes('When a provider is "ready", its automations array is complete'),
			warnsAboutFalseEmpty: description.includes('otherwise it may be incomplete, including when empty'),
			describesCapabilities: description.includes('canCreateAutomation') && description.includes('availableOperations'),
		}, {
			scopesState: true,
			preservesOtherProviders: true,
			definesComplete: true,
			warnsAboutFalseEmpty: true,
			describesCapabilities: true,
		});

	});

	test('listAutomations excludes disabled providers', async () => {
		const service = new FakeAutomationService();
		const tool = createListAutomationsTool(service, createConfigurationService(), [{ id: 'cloud', enabled: false }]);
		const result = await invoke(tool, {});
		assert.deepStrictEqual(JSON.parse(getText(result)), []);
	});

	test('listAutomations keeps ready provider results independent from an unavailable provider', async () => {
		const localAutomation = createAutomation();
		const automationService = new FakeAutomationService([localAutomation]);
		const tool = createListAutomationsTool(automationService, createConfigurationService(), [
			{ id: 'local-agent-host', label: 'Local Agent Host', automations: [localAutomation] },
			{ id: 'remote-agent-host', label: 'Remote Agent Host', state: 'unavailable', canCreateAutomation: false, unavailableReason: 'Reconnect to the remote Agent Host.' },
		]);

		const result = await invoke(tool, {});

		assert.deepStrictEqual({
			providers: JSON.parse(getText(result)),
			message: result.toolResultMessage,
		}, {
			providers: [
				{
					providerId: 'local-agent-host',
					providerLabel: 'Local Agent Host',
					state: 'ready',
					canCreateAutomation: true,
					automations: [{
						id: 'automation-1',
						name: 'Daily review',
						prompt: 'Review the repository',
						schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
						target: {
							kind: 'workspace',
							folderUri: 'file:///workspace',
							providerId: 'local-agent-host',
							sessionTypeId: 'copilot',
							isolation: { kind: 'default' },
						},
						modelId: 'gpt-test',
						mode: 'agent',
						permissionLevel: 'default',
						disableConditions: [],
						enabled: true,
						createdAt: NOW,
						updatedAt: NOW,
						lastRunAt: null,
						nextRunAt: '2026-01-02T09:00:00.000Z',
						availableOperations: ['run', 'update', 'delete'],
					}],
				},
				{
					providerId: 'remote-agent-host',
					providerLabel: 'Remote Agent Host',
					state: 'unavailable',
					canCreateAutomation: false,
					unavailableReason: 'Reconnect to the remote Agent Host.',
					automations: [],
				},
			],
			message: 'Visible automations: 1; incomplete providers: 1 of 2',
		});
	});

	test('listAutomations preserves visible rows without advertising operations when unavailable', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		automationService.available = false;
		const tool = createListAutomationsTool(automationService, createConfigurationService(), [{
			id: 'local-agent-host',
			label: 'Local Agent Host',
			state: 'unavailable',
			canCreateAutomation: false,
			automations: [automation],
		}]);

		const result = await invoke(tool, {});
		const providers = JSON.parse(getText(result));

		assert.deepStrictEqual({
			state: providers[0].state,
			ids: providers[0].automations.map((automation: { id: string }) => automation.id),
			availableOperations: providers[0].automations[0].availableOperations,
			message: result.toolResultMessage,
		}, {
			state: 'unavailable',
			ids: ['automation-1'],
			availableOperations: [],
			message: 'Visible automations: 1; incomplete providers: 1 of 1',
		});
	});

	test('listAutomations emits flat aliases only for legacy rows', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const tool = createListAutomationsTool(automationService, createConfigurationService());

		const result = await invoke(tool, {});
		const listed = JSON.parse(getText(result))[0].automations[0];

		assert.deepStrictEqual({
			sessionTemplate: listed.sessionTemplate,
			modelId: listed.modelId,
			mode: listed.mode,
			permissionLevel: listed.permissionLevel,
		}, {
			sessionTemplate: undefined,
			modelId: 'gpt-test',
			mode: 'agent',
			permissionLevel: 'default',
		});
	});

	test('runAutomation confirms and starts a manual run', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const runner = new RecordingAutomationRunner(automationService);
		const tool = new RunAutomationTool(automationService, runner, createConfigurationService());
		const parameters = { automationId: automation.id };
		const invocationCancellation = new CancellationTokenSource();

		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'call-1',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		const message = prepared.confirmationMessages?.message;
		const result = await invoke(tool, parameters, SESSION_RESOURCE, invocationCancellation.token);
		invocationCancellation.cancel();
		const runTokenCancelledAfterDispatch = runner.tokens[0]?.isCancellationRequested;
		invocationCancellation.dispose();

		assert.deepStrictEqual({
			confirmationTitle: prepared.confirmationMessages?.title,
			confirmationMessage: typeof message === 'string' ? message : message?.value,
			calls: runner.calls,
			runTokenCancelledAfterDispatch,
			result: JSON.parse(getText(result)),
		}, {
			confirmationTitle: 'Run Automation?',
			confirmationMessage: 'Run **Daily review** (`automation-1`) now? This starts a new agent session using the automation\'s configured prompt and permissions.',
			calls: [{
				automationId: 'automation-1',
				cancelled: false,
			}],
			runTokenCancelledAfterDispatch: false,
			result: {
				status: 'started',
				automation: { id: 'automation-1', name: 'Daily review' },
				run: {
					id: 'run-1',
					status: 'running',
					sessionResource: SESSION_RESOURCE.toString(),
				},
			},
		});
	});

	test('runAutomation still starts manual runs when scheduling is disabled', async () => {
		const automation = createAutomation({ enabled: false, disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] });
		const automationService = new FakeAutomationService([automation]);
		const runner = new RecordingAutomationRunner(automationService);
		const tool = new RunAutomationTool(automationService, runner, createConfigurationService());

		const result = await invoke(tool, { automationId: automation.id });

		assert.deepStrictEqual({
			calls: runner.calls,
			status: JSON.parse(getText(result)).status,
		}, {
			calls: [{ automationId: 'automation-1', cancelled: false }],
			status: 'started',
		});
	});

	test('runAutomation reports acceptance without a fabricated run or session', async () => {
		const automation = createAutomation();
		const service = new FakeAutomationService([automation]);
		const runner = new class extends mock<IAutomationRunner>() {
			override runOnce(): IAutomationRunOperation {
				return { whenDispatched: Promise.resolve({ kind: 'accepted' }), whenCompleted: Promise.resolve() };
			}
		}();
		const result = await invoke(new RunAutomationTool(service, runner, createConfigurationService()), { automationId: automation.id }, SESSION_RESOURCE);
		assert.deepStrictEqual(JSON.parse(getText(result)), { status: 'accepted', automation: { id: automation.id, name: automation.name } });
	});

	test('runAutomation reports the active run when the runner declines to claim it', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		automationService.addRun({
			id: 'active-run',
			automationId: automation.id,
			status: 'running',
			trigger: 'manual',
			sessionResource: SESSION_RESOURCE,
			startedAt: NOW,
		});
		const runner = new RecordingAutomationRunner(automationService);
		const tool = new RunAutomationTool(automationService, runner, createConfigurationService());
		const parameters = { automationId: automation.id };

		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'call-1',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		const result = await invoke(tool, parameters);

		assert.deepStrictEqual({
			confirmation: prepared.confirmationMessages,
			// The runner owns the claim, so the tool still dispatches and lets it decline.
			runsCreated: automationService.runs.get().length,
			result: JSON.parse(getText(result)),
		}, {
			confirmation: undefined,
			runsCreated: 1,
			result: {
				status: 'already_running',
				automation: { id: 'automation-1', name: 'Daily review' },
				run: {
					id: 'active-run',
					status: 'running',
					sessionResource: SESSION_RESOURCE.toString(),
				},
			},
		});
	});

	test('runAutomation reports when dispatch does not start a run', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const runner = new RecordingAutomationRunner(automationService);
		runner.notStarted = { kind: 'notStarted', reason: 'targetUnavailable' };
		const tool = new RunAutomationTool(automationService, runner, createConfigurationService());

		const result = await invoke(tool, { automationId: automation.id });

		assert.deepStrictEqual({
			error: result.toolResultError,
			calls: runner.calls.length,
		}, {
			error: 'Automation "automation-1" did not start. Its configured agent is unavailable.',
			calls: 1,
		});
	});

	test('deleteAutomation provides Delete and Cancel confirmation options', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const tool = new DeleteAutomationTool(automationService, createConfigurationService());
		const parameters = { automationId: automation.id };

		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'call-1',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		const message = prepared?.confirmationMessages?.message;
		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, 'delete');

		assert.deepStrictEqual({
			confirmationTitle: prepared?.confirmationMessages?.title,
			confirmationMessage: typeof message === 'string' ? message : message?.value,
			allowAutoConfirm: prepared?.confirmationMessages?.allowAutoConfirm,
			options: prepared?.confirmationMessages?.customOptions,
			deleted: automationService.deleted,
			automations: automationService.automations.get(),
			result: JSON.parse(getText(result)),
		}, {
			confirmationTitle: 'Delete Automation?',
			confirmationMessage: 'Delete **Daily review** (`automation-1`)? This will permanently delete the automation, its run history, and the associated sessions. This cannot be undone. Runs already in flight will continue.',
			allowAutoConfirm: undefined,
			options: [
				{ id: 'delete', label: 'Delete', kind: ConfirmationOptionKind.Approve },
				{ id: 'cancel', label: 'Cancel', kind: ConfirmationOptionKind.Deny },
			],
			deleted: ['automation-1'],
			automations: [],
			result: {
				status: 'deleted',
				automation: { id: 'automation-1', name: 'Daily review' },
			},
		});
	});

	for (const supportsHistoryChoice of [true, false]) {
		test(`deleteAutomation always requests history deletion (history capability: ${supportsHistoryChoice})`, async () => {
			const automation = createAutomation();
			const options: (IDeleteAutomationOptions | undefined)[] = [];
			const service = new class extends FakeAutomationService {
				override supportsDeleteHistoryChoice(): boolean { return supportsHistoryChoice; }
				override async deleteAutomation(_id: string, guard?: AutomationMutationGuard, value?: IDeleteAutomationOptions): Promise<void> {
					guard?.();
					options.push(value);
				}
			}([automation]);
			const tool = new DeleteAutomationTool(service, createConfigurationService());
			const parameters = { automationId: automation.id };
			const prepared = await tool.prepareToolInvocation({ parameters, toolCallId: 'delete', chatSessionResource: SESSION_RESOURCE }, CancellationToken.None);
			await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, 'cancel');
			assert.deepStrictEqual(options, []);
			await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, 'delete');
			const message = prepared.confirmationMessages?.message;
			assert.deepStrictEqual({
				options,
				confirmation: (typeof message === 'string' ? message : message?.value)?.includes('This cannot be undone'),
				schema: tool.getToolData().inputSchema,
			}, {
				options: [supportsHistoryChoice ? { deleteHistory: true } : undefined],
				confirmation: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					properties: { automationId: { type: 'string', description: 'Stable automation ID from listAutomations.' } },
					required: ['automationId'],
				},
			});
		});

		test(`deleteAutomation rejects the removed history option (history capability: ${supportsHistoryChoice})`, async () => {
			const automation = createAutomation();
			const service = new class extends FakeAutomationService {
				override supportsDeleteHistoryChoice(): boolean { return supportsHistoryChoice; }
			}([automation]);
			const tool = new DeleteAutomationTool(service, createConfigurationService());
			const parameters = { automationId: automation.id, deleteHistory: false };
			await assert.rejects(tool.prepareToolInvocation({ parameters, toolCallId: 'keep', chatSessionResource: SESSION_RESOURCE }, CancellationToken.None), /unsupported "deleteHistory" property/);
			const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, 'delete');
			assert.deepStrictEqual({ deleted: service.deleted, error: result.toolResultError }, {
				deleted: [],
				error: 'deleteAutomation input has an unsupported "deleteHistory" property.',
			});
		});
	}

	test('listAutomations does not advertise a history retention choice', async () => {
		const service = new class extends FakeAutomationService {
			override supportsDeleteHistoryChoice(): boolean { return true; }
		}([createAutomation()]);
		const tool = createListAutomationsTool(service, createConfigurationService());
		const result = await invoke(tool, {});
		assert.strictEqual(getText(result).includes('supportsDeleteHistoryChoice'), false);
	});

	test('deleteAutomation rejects stale IDs before confirmation', async () => {
		const automationService = new FakeAutomationService();
		const tool = new DeleteAutomationTool(automationService, createConfigurationService());
		const parameters = { automationId: 'missing' };

		await assert.rejects(
			tool.prepareToolInvocation!({
				parameters,
				toolCallId: 'call-1',
				chatSessionResource: SESSION_RESOURCE,
			}, CancellationToken.None),
			/Automation "missing" does not exist/,
		);
		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, 'delete');

		assert.deepStrictEqual({
			error: result.toolResultError,
			deleted: automationService.deleted,
		}, {
			error: 'Automation "missing" does not exist. Call listAutomations to refresh the available IDs.',
			deleted: [],
		});
	});

	test('deleteAutomation Cancel option makes no changes', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const tool = new DeleteAutomationTool(automationService, createConfigurationService());

		const result = await invoke(tool, { automationId: automation.id }, SESSION_RESOURCE, CancellationToken.None, 'cancel');

		assert.deepStrictEqual({
			result: JSON.parse(getText(result)),
			deleted: automationService.deleted,
			automations: automationService.automations.get(),
		}, {
			result: {
				status: 'cancelled',
				message: 'The automation was not deleted.',
			},
			deleted: [],
			automations: [automation],
		});
	});

	test('deleteAutomation runs without a custom button after approval', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const tool = new DeleteAutomationTool(automationService, createConfigurationService());

		const result = await invoke(
			tool,
			{ automationId: automation.id },
			SESSION_RESOURCE,
			CancellationToken.None,
		);

		assert.deepStrictEqual({
			result: JSON.parse(getText(result)),
			deleted: automationService.deleted,
			automations: automationService.automations.get(),
		}, {
			result: {
				status: 'deleted',
				automation: { id: automation.id, name: automation.name },
			},
			deleted: [automation.id],
			automations: [],
		});
	});

	test('deleteAutomation cancellation makes no changes', async () => {
		const automation = createAutomation();
		const automationService = new FakeAutomationService([automation]);
		const tokenSource = new CancellationTokenSource();
		tokenSource.cancel();
		const tool = new DeleteAutomationTool(automationService, createConfigurationService());

		const result = await invoke(tool, { automationId: automation.id }, SESSION_RESOURCE, tokenSource.token, 'delete');
		tokenSource.dispose();

		assert.deepStrictEqual({
			result: JSON.parse(getText(result)),
			deleted: automationService.deleted,
			automations: automationService.automations.get(),
		}, {
			result: {
				status: 'cancelled',
				message: 'The automation was not deleted.',
			},
			deleted: [],
			automations: [automation],
		});
	});

	test('configureAutomation prepares normal create and update confirmations', async () => {
		const existing = createAutomation();
		const tool = createConfigureAutomationTool(
			new FakeAutomationService([existing]),
			new FakeSessionsManagementService(createSession({ workspace: FOLDER })),
			createConfigurationService(),
		);
		const createParameters = {
			name: 'Morning review',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily' },
		};
		const createPrepared = await tool.prepareToolInvocation!({
			parameters: createParameters,
			toolCallId: 'create-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		const updatePrepared = await tool.prepareToolInvocation!({
			parameters: { automationId: existing.id, name: 'Updated review' },
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);

		assert.deepStrictEqual({
			create: {
				title: createPrepared.confirmationMessages?.title,
				message: typeof createPrepared.confirmationMessages?.message === 'string'
					? createPrepared.confirmationMessages.message
					: createPrepared.confirmationMessages?.message?.value,
				toolSpecificData: createPrepared.toolSpecificData,
			},
			update: {
				title: updatePrepared.confirmationMessages?.title,
				message: typeof updatePrepared.confirmationMessages?.message === 'string'
					? updatePrepared.confirmationMessages.message
					: updatePrepared.confirmationMessages?.message?.value,
				expectedId: updatePrepared.toolSpecificData?.kind === 'automationConfiguration'
					? updatePrepared.toolSpecificData.expectedAutomationId
					: undefined,
			},
		}, {
			create: {
				title: 'Create Automation?',
				message: 'Create the automation **Morning review**?',
				toolSpecificData: { kind: 'input', rawInput: createParameters, editable: false },
			},
			update: {
				title: 'Update Automation?',
				message: 'Apply the proposed changes to **Daily review** (`automation-1`)?',
				expectedId: existing.id,
			},
		});
	});

	test('configureAutomation prepares end-date confirmations', async () => {
		const existing = createAutomation({ disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] });
		const tool = createConfigureAutomationTool(
			new FakeAutomationService([existing]),
			new FakeSessionsManagementService(createSession({ workspace: FOLDER })),
			createConfigurationService(),
		);
		const createPrepared = await tool.prepareToolInvocation!({
			parameters: {
				name: 'Morning review',
				prompt: 'Review open pull requests',
				schedule: { interval: 'daily' },
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
			},
			toolCallId: 'create-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		const updatePrepared = await tool.prepareToolInvocation!({
			parameters: { automationId: existing.id, disableConditions: [] },
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);

		assert.deepStrictEqual({
			createMessage: typeof createPrepared.confirmationMessages?.message === 'string'
				? createPrepared.confirmationMessages.message
				: createPrepared.confirmationMessages?.message?.value,
			updateMessage: typeof updatePrepared.confirmationMessages?.message === 'string'
				? updatePrepared.confirmationMessages.message
				: updatePrepared.confirmationMessages?.message?.value,
		}, {
			createMessage: 'Create the automation **Morning review**?\n\nDisable scheduling at 2099-01-01T00:00:00Z.',
			updateMessage: 'Apply the proposed changes to **Daily review** (`automation-1`)?\n\nNo scheduling end date.',
		});
	});

	test('configureAutomation retains the end date and warns before enabling an expired date', async () => {
		const disableConditions = [
			{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2000-01-01T00:00:00Z' },
		];
		const existing = createAutomation({ enabled: false, disableConditions });
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), createConfigurationService());
		const prepared = await tool.prepareToolInvocation!({
			parameters: { automationId: existing.id, enabled: true },
			toolCallId: 'enable-expired',
			chatSessionResource: undefined,
		}, CancellationToken.None);
		assert.ok(prepared.confirmationMessages);
		assert.strictEqual(automationService.updated.length, 0);
		await invoke(tool, { automationId: existing.id, enabled: true }, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);
		const result = await invoke(tool, { automationId: existing.id, disableConditions });
		assert.deepStrictEqual({
			patches: automationService.updated.map(update => update.patch),
			conditions: JSON.parse(getText(result)).automation.disableConditions,
		}, { patches: [{ enabled: true }, { disableConditions }], conditions: disableConditions });
	});

	for (const operation of ['create', 'update'] as const) {
		for (const offset of [-1, 0, 1]) {
			test(`configureAutomation ${operation} requires a future date (${offset}ms from now)`, () => runWithFakedTimers({ useFakeTimers: true, startTime: Date.parse(NOW) }, async () => {
				const existing = createAutomation({
					disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' }],
				});
				const automationService = new FakeAutomationService([existing]);
				const tool = createConfigureAutomationTool(
					automationService,
					new FakeSessionsManagementService(createSession({ quickChat: true }), true),
					createConfigurationService(),
				);
				const disableConditions = [{ kind: AutomationDisableConditionKind.AfterDate, date: new Date(Date.now() + offset).toISOString() }];
				const parameters = operation === 'create'
					? { name: 'Hello World', prompt: 'Hello World', schedule: { interval: 'hourly' }, disableConditions }
					: { automationId: existing.id, disableConditions };
				const preparation = tool.prepareToolInvocation({
					parameters, toolCallId: 'date-boundary', chatSessionResource: SESSION_RESOURCE,
				}, CancellationToken.None);
				if (offset <= 0) {
					await assert.rejects(preparation);
				} else {
					await preparation;
				}
				const result = await invoke(tool, parameters);
				assert.deepStrictEqual({
					rejected: result.toolResultError !== undefined,
					savedConditions: [...automationService.created, ...automationService.updated.map(update => update.patch)].map(value => value.disableConditions),
				}, {
					rejected: offset <= 0,
					savedConditions: offset <= 0 ? [] : [disableConditions],
				});
			}));
		}

		for (const approvalDelay of [1000, 1001]) {
			test(`configureAutomation ${operation} rejects a date reached during approval (${approvalDelay}ms)`, () => runWithFakedTimers({ useFakeTimers: true, startTime: Date.parse(NOW) }, async () => {
				const existing = createAutomation();
				const automationService = new FakeAutomationService([existing]);
				const tool = createConfigureAutomationTool(
					automationService,
					new FakeSessionsManagementService(createSession({ quickChat: true }), true),
					createConfigurationService(),
				);
				const disableConditions = [{ kind: AutomationDisableConditionKind.AfterDate, date: new Date(Date.now() + 1000).toISOString() }];
				const parameters = operation === 'create'
					? { name: 'Hello World', prompt: 'Hello World', schedule: { interval: 'hourly' }, disableConditions }
					: { automationId: existing.id, disableConditions };
				const prepared = await tool.prepareToolInvocation({
					parameters, toolCallId: 'approval-delay', chatSessionResource: SESSION_RESOURCE,
				}, CancellationToken.None);

				await timeout(approvalDelay);
				const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);

				assert.deepStrictEqual({
					rejected: result.toolResultError !== undefined,
					created: automationService.created,
					updated: automationService.updated,
				}, { rejected: true, created: [], updated: [] });
			}));
		}
	}

	test('configureAutomation allows unrelated edits and clearing while preserving a saved expired date', () => runWithFakedTimers({ useFakeTimers: true, startTime: Date.parse(NOW) }, async () => {
		const date = { kind: AutomationDisableConditionKind.AfterDate as const, date: NOW };
		const existing = createAutomation({
			enabled: false,
			disableConditions: [date],
		});
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), createConfigurationService());
		const patches: IUpdateAutomationOptions[] = [
			{ name: 'Renamed' },
			{ disableConditions: [date] },
			{ disableConditions: [] },
		];
		const errors = [];
		for (const patch of patches) {
			const parameters = { automationId: existing.id, ...patch };
			await tool.prepareToolInvocation({ parameters, toolCallId: 'preserve-expired-date', chatSessionResource: SESSION_RESOURCE }, CancellationToken.None);
			errors.push((await invoke(tool, parameters)).toolResultError);
		}
		assert.deepStrictEqual({
			errors,
			patches: automationService.updated.map(update => update.patch),
		}, { errors: [undefined, undefined, undefined], patches });
	}));

	test('one-time requests target the originating peer chat rather than the presentation context', async () => {
		const service = new FakeAutomationService();
		const session = createSession({ workspace: FOLDER });
		const sessions = new class extends FakeSessionsManagementService {
			override getSessionForChatResource(resource?: URI) {
				return resource?.toString() === CHAT_RESOURCE.toString() ? { session, chat: upcastPartial<IChat>({ resource: CHAT_RESOURCE }) } : undefined;
			}
		}(session);
		const scheduled = new FakeScheduledChatsService(service);
		const tool = createConfigureAutomationTool(service, sessions, createConfigurationService(), NullTelemetryService, scheduled);
		const parameters = { name: 'Check build', prompt: 'Check the build result', schedule: { interval: 'once', runAt: '2099-01-01T10:00:00Z' } };
		const prepared = await tool.prepareToolInvocation!({ parameters, toolCallId: 'call-1', chatSessionResource: URI.parse('other:/presentation'), originatingChatResource: CHAT_RESOURCE }, CancellationToken.None);
		const result = await invoke(tool, parameters, URI.parse('other:/presentation'), CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		const message = prepared.confirmationMessages?.message;
		const confirmation = (typeof message === 'string' ? message : message?.value)?.replaceAll('&nbsp;', ' ');
		assert.deepStrictEqual({
			created: service.created,
			status: JSON.parse(getText(result)).status,
			conversation: JSON.parse(getText(result)).automation.conversation,
			confirmsPromptAndDestination: confirmation?.includes(parameters.prompt) && confirmation.includes('The original conversation'),
			operations: scheduled.operations.length,
		}, {
			created: [{
				name: parameters.name, prompt: parameters.prompt,
				purpose: 'scheduledChat', conversation: { sessionResource: SESSION_RESOURCE, chatResource: CHAT_RESOURCE },
				schedule: { interval: 'once', runAt: '2099-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'workspace', folderUri: FOLDER, providerId: 'local-agent-host', sessionTypeId: 'copilot', isolation: { kind: 'default' } },
			}],
			status: 'created',
			conversation: { sessionResource: SESSION_RESOURCE.toString(), chatResource: CHAT_RESOURCE.toString() },
			confirmsPromptAndDestination: true,
			operations: 1,
		});
	});

	test('listing separates scheduling availability, exact destinations and unresolved handoffs', async () => {
		const existing = createAutomation({
			purpose: 'scheduledChat', conversation: { sessionResource: SESSION_RESOURCE, chatResource: CHAT_RESOURCE },
			oneTimeRunId: 'claimed', oneTimeDispatchedAt: NOW,
		});
		const service = new FakeAutomationService([existing]);
		const scheduled = new class extends FakeScheduledChatsService {
			override getPendingRequests(): readonly IPendingScheduledChatRequest[] {
				return [{ handoffId: 'pending', automationId: 'requested-id', providerId: 'local-agent-host', name: 'Pending', prompt: 'Check build', runAt: '2099-01-01T10:00:00.000Z' }];
			}
		}(service);
		scheduled.enabled.set(false, undefined);
		const providers = upcastPartial<ISessionsProvidersService>({
			getProviders: () => [upcastPartial<ISessionsProvider>({
				id: 'local-agent-host', label: 'Local',
				automations: upcastPartial<ISessionsProviderAutomations>({
					catalogueState: constObservable('ready'), canCreateAutomation: constObservable(true),
					supportsOneTimeAutomation: constObservable(true), supportsExistingChatAutomation: constObservable(true),
					automations: service.automations,
				}),
			})],
		});
		const tool = new ListAutomationsTool(service, createConfigurationService(), providers, scheduled);
		const [provider] = JSON.parse(getText(await invoke(tool, {})));
		assert.deepStrictEqual({
			support: provider.scheduling.supportsOneTime,
			canSchedule: provider.scheduling.canSchedule,
			reason: provider.scheduling.unavailableReason,
			hasClock: Number.isFinite(Date.parse(provider.scheduling.currentTime)) && typeof provider.scheduling.timeZone === 'string',
			pending: provider.pendingScheduledRequests,
			receipt: provider.automations[0].oneTimeRunId,
			destination: provider.automations[0].conversation,
		}, {
			support: true, canSchedule: false, reason: 'Send Later is disabled.', hasClock: true,
			pending: scheduled.getPendingRequests(),
			receipt: 'claimed', destination: { sessionResource: SESSION_RESOURCE.toString(), chatResource: CHAT_RESOURCE.toString() },
		});
	});

	test('an uncertain scheduling result exposes its saved identity without claiming creation', async () => {
		const service = new FakeAutomationService();
		const pending = { handoffId: 'handoff', automationId: 'requested-id', name: 'Check', prompt: 'Check build', runAt: '2099-01-01T10:00:00.000Z' };
		const scheduled = new class extends FakeScheduledChatsService {
			override async scheduleRequest(): Promise<ScheduledChatSubmission> {
				return { status: 'unknown', pending, message: 'Acknowledgement lost' };
			}
		}(service);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService(), NullTelemetryService, scheduled);
		const result = await invoke(tool, { name: 'Check', prompt: 'Check build', schedule: { interval: 'once', runAt: pending.runAt } }, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		assert.deepStrictEqual({ result: JSON.parse(getText(result)), data: result.toolSpecificData, created: service.created }, {
			result: { status: 'unknown', ...pending, message: 'Acknowledgement lost' }, data: undefined, created: [],
		});
	});

	test('explicit currentSession one-time requests capture configuration and create a new conversation', async () => {
		const service = new FakeAutomationService();
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService());
		await invoke(tool, { name: 'Review', prompt: 'Review the repository at /workspace', schedule: { interval: 'once', runAt: '2099-01-01T10:00:00Z' }, target: { kind: 'currentSession' } }, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		assert.deepStrictEqual({
			count: service.created.length, conversation: service.created[0].conversation, template: service.created[0].sessionTemplate,
			target: service.created[0].target,
		}, {
			count: 1, conversation: undefined, template: { modelId: 'captured-model', config: { permission: 'default' } },
			target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilot' },
		});
	});

	test('one-time requests reject ambiguous identity, unsupported capabilities and incompatible input', async () => {
		const service = new FakeAutomationService();
		const scheduled = new FakeScheduledChatsService(service);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService(), NullTelemetryService, scheduled);
		const valid = { name: 'Check', prompt: 'Check build', schedule: { interval: 'once', runAt: '2099-01-01T10:00:00Z' } };
		const inputs = [
			{ ...valid, schedule: { interval: 'once' } },
			{ ...valid, schedule: { interval: 'once', runAt: '2099-02-30T10:00:00Z' } },
			{ ...valid, schedule: { ...valid.schedule, scheduleHour: 10 } },
			{ ...valid, enabled: false },
			{ ...valid, sessionTemplate: { modelId: 'override' } },
			{ ...valid, permissionLevel: 'autopilot' },
			{ ...valid, target: { kind: 'currentChat', providerId: 'other' } },
			{ ...valid, schedule: { interval: 'daily' }, target: { kind: 'currentChat' } },
		];
		const blocked = await Promise.all(inputs.map(parameters => invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE)));
		blocked.push(await invoke(tool, valid));
		scheduled.enabled.set(false, undefined);
		blocked.push(await invoke(tool, valid, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE));
		scheduled.enabled.set(true, undefined);
		service.availableProviders.set([], undefined);
		blocked.push(await invoke(tool, valid, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE));
		assert.deepStrictEqual({ blocked: blocked.map(result => !!result.toolResultError), writes: service.created }, { blocked: Array(11).fill(true), writes: [] });
	});

	test('past one-time requests fail before approval with a handled input error', async () => {
		const service = new FakeAutomationService();
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService());
		const parameters = { name: 'Check', prompt: 'Private request', schedule: { interval: 'once', runAt: NOW } };
		await assert.rejects(tool.prepareToolInvocation({ parameters, toolCallId: 'call-1', chatSessionResource: SESSION_RESOURCE, originatingChatResource: CHAT_RESOURCE }, CancellationToken.None), /Choose a future send time/);
		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		assert.deepStrictEqual({ error: !!result.toolResultError, leaksPrompt: getText(result).includes(parameters.prompt), creates: service.created }, { error: true, leaksPrompt: false, creates: [] });
	});

	test('one-time requests reject end-date input before approval or mutation', async () => {
		const schedule = { interval: 'once' as const, runAt: '2099-01-01T10:00:00Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
		const existing = createAutomation({ schedule, purpose: 'scheduledChat' });
		const service = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService());
		const errors = [];
		for (const identity of [{ name: 'Check', prompt: 'Check build', schedule: { interval: 'once', runAt: schedule.runAt } }, { automationId: existing.id }]) {
			for (const disableConditions of [[], [{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T09:00:00Z' }]]) {
				const parameters = { ...identity, disableConditions };
				await assert.rejects(tool.prepareToolInvocation({
					parameters, toolCallId: 'once-date', chatSessionResource: SESSION_RESOURCE, originatingChatResource: CHAT_RESOURCE,
				}, CancellationToken.None), /one-time request cannot include "disableConditions"/);
				const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
				errors.push(!!result.toolResultError);
			}
		}
		assert.deepStrictEqual({ errors, creates: service.created, updates: service.updated }, { errors: [true, true, true, true], creates: [], updates: [] });
	});

	test('currentSession replay does not reacquire configuration and saved overdue requests may be reconciled', async () => {
		const service = new FakeAutomationService();
		let captures = 0;
		const sessions = new class extends FakeSessionsManagementService {
			override async getAutomationSessionConfiguration() {
				if (++captures > 1) {
					throw new Error('Configuration is not available after reload');
				}
				return super.getAutomationSessionConfiguration();
			}
		}(createSession({ quickChat: true }), true);
		const scheduled = new FakeScheduledChatsService(service);
		const tool = createConfigureAutomationTool(service, sessions, createConfigurationService(), NullTelemetryService, scheduled);
		const parameters = { name: 'Check', prompt: 'Check build', schedule: { interval: 'once', runAt: '2099-01-01T10:00:00Z' }, target: { kind: 'currentSession' } };
		await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, undefined, CHAT_RESOURCE);
		await tool.prepareToolInvocation({ parameters: { ...parameters, schedule: { interval: 'once', runAt: NOW } }, toolCallId: 'call-1', chatSessionResource: SESSION_RESOURCE, originatingChatResource: CHAT_RESOURCE }, CancellationToken.None);
		assert.deepStrictEqual({ captures, creates: service.created.length }, { captures: 1, creates: 1 });
	});

	test('one-time creation rechecks cancellation after capturing configuration', async () => {
		const service = new FakeAutomationService();
		const token = new CancellationTokenSource();
		const sessions = new class extends FakeSessionsManagementService {
			override async getAutomationSessionConfiguration() {
				token.cancel();
				return super.getAutomationSessionConfiguration();
			}
		}(createSession({ quickChat: true }), true);
		try {
			const tool = createConfigureAutomationTool(service, sessions, createConfigurationService());
			const result = await invoke(tool, { name: 'Check', prompt: 'Check build', schedule: { interval: 'once', runAt: '2099-01-01T10:00:00Z' }, target: { kind: 'currentSession' } }, SESSION_RESOURCE, token.token, undefined, undefined, CHAT_RESOURCE);
			assert.deepStrictEqual({ status: JSON.parse(getText(result)).status, created: service.created }, { status: 'cancelled', created: [] });
		} finally {
			token.dispose();
		}
	});

	test('scheduled request updates preserve captured text and allow cancellation with Send Later disabled', async () => {
		const existing = createAutomation({
			purpose: 'scheduledChat', request: { text: 'Original', origin: { kind: MessageKind.Automation } }, prompt: 'Original',
			schedule: { interval: 'once', runAt: '2099-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			conversation: { sessionResource: SESSION_RESOURCE, chatResource: CHAT_RESOURCE },
		});
		const service = new FakeAutomationService([existing]);
		const scheduled = new FakeScheduledChatsService(service);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), createConfigurationService(), NullTelemetryService, scheduled);
		service.availableProviders.set([], undefined);
		const parameters = { automationId: existing.id, prompt: 'Updated', schedule: { runAt: '2099-01-02T10:00:00Z' } };
		const prepared = await tool.prepareToolInvocation({ parameters, toolCallId: 'update', chatSessionResource: SESSION_RESOURCE }, CancellationToken.None);
		const message = prepared.confirmationMessages?.message;
		assert.ok(typeof message !== 'string' && message?.value.includes('Updated') && message.value.includes('2099'));
		await invoke(tool, parameters);
		scheduled.enabled.set(false, undefined);
		await invoke(tool, { automationId: existing.id, enabled: false });
		assert.deepStrictEqual(service.updated.map(update => update.patch), [{
			prompt: 'Updated', request: { ...existing.request, text: 'Updated' },
			schedule: { ...existing.schedule, runAt: '2099-01-02T10:00:00.000Z' },
		}, { enabled: false }]);
	});

	test('scheduled requests cannot be retargeted, rearmed, converted to recurring or lose attachments', async () => {
		const existing = createAutomation({
			purpose: 'scheduledChat',
			schedule: { interval: 'once', runAt: '2099-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			request: { text: 'Review', origin: { kind: MessageKind.Automation }, attachments: [{ type: MessageAttachmentKind.Simple, label: 'Selection', modelRepresentation: 'Captured content' }] },
		});
		const service = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), createConfigurationService());
		const patches = [
			{ prompt: 'Replace' }, { schedule: { interval: 'daily' } }, { target: { kind: 'currentSession' } },
			{ sessionTemplate: { modelId: 'override' } }, { enabled: false, prompt: 'Replace' },
		];
		const blocked = await Promise.all(patches.map(patch => invoke(tool, { automationId: existing.id, ...patch })));
		service.automations.set([{ ...existing, enabled: false }], undefined);
		blocked.push(await invoke(tool, { automationId: existing.id, enabled: true }));
		service.automations.set([{ ...existing, oneTimeRunId: 'consumed' }], undefined);
		blocked.push(await invoke(tool, { automationId: existing.id, schedule: { runAt: '2099-01-02T10:00:00Z' } }));
		assert.deepStrictEqual({ blocked: blocked.map(result => !!result.toolResultError), writes: service.updated }, { blocked: Array(7).fill(true), writes: [] });
	});

	test('existing-conversation run and delete confirmations do not claim new-session ownership', async () => {
		const existing = createAutomation({ conversation: { sessionResource: SESSION_RESOURCE, chatResource: CHAT_RESOURCE } });
		const queued: IAutomationRun = { id: 'queued-run', automationId: existing.id, status: 'completed', trigger: 'manual', startedAt: NOW };
		const service = new class extends FakeAutomationService {
			override async runAutomation() {
				return { kind: 'dispatched' as const, run: queued, whenCompleted: Promise.resolve() };
			}
		}([existing]);
		const context = { parameters: { automationId: existing.id }, toolCallId: 'call', chatSessionResource: SESSION_RESOURCE };
		const run = await new RunAutomationTool(service, new RecordingAutomationRunner(service), createConfigurationService()).prepareToolInvocation(context, CancellationToken.None);
		const remove = await new DeleteAutomationTool(service, createConfigurationService()).prepareToolInvocation(context, CancellationToken.None);
		assert.deepStrictEqual([run, remove].map(prepared => {
			const message = prepared.confirmationMessages?.message;
			return typeof message === 'string' ? message : message?.value;
		}), [
			'Send **Daily review** (`automation-1`) now? This queues the request in its original conversation without interrupting the current turn. Queue acceptance does not mean the requested work has completed.',
			'Delete **Daily review** (`automation-1`) and its scheduling history? This does not delete the original conversation or stop a request already queued there. To cancel a pending send without deleting its record, disable its schedule instead.',
		]);
		const provider = upcastPartial<ISessionsProvider>({
			id: 'local-agent-host',
			automations: upcastPartial<ISessionsProviderAutomations>({ catalogueState: constObservable('ready') }),
		});
		const providers = new class extends mock<ISessionsProvidersService>() {
			override getProvider<T extends ISessionsProvider>(): T | undefined { return provider as T; }
		}();
		const errors: string[] = [];
		const runner = new AutomationRunner(service, providers, new NullLogService(), upcastPartial<INotificationService>({ error: message => errors.push(String(message)) }));
		const result = await invoke(new RunAutomationTool(service, runner, createConfigurationService()), context.parameters);
		assert.deepStrictEqual({ result: JSON.parse(getText(result)), errors }, {
			result: { status: 'queued', automation: { id: existing.id, name: existing.name }, run: { id: queued.id, status: 'completed' } },
			errors: [],
		});
	});

	test('configureAutomation schema offers local weekdays and cron schedules', () => {
		const tool = createConfigureAutomationTool(new FakeAutomationService(), new FakeSessionsManagementService(undefined), createConfigurationService());
		const schedule = tool.getToolData().inputSchema?.properties?.schedule;
		assert.deepStrictEqual({
			intervals: schedule?.properties?.interval.enum,
			localWeekdays: schedule?.properties?.interval.description?.includes('Monday-Friday at the same local time'),
			excludesCloud: schedule?.properties?.interval.description?.includes('not supported by Cloud'),
			hour: schedule?.properties?.scheduleHour.description?.includes('weekdays'),
			minute: schedule?.properties?.scheduleMinute.description?.includes('weekdays'),
			cronExpression: schedule?.properties?.cronExpression.type,
			cronTimeZone: schedule?.properties?.cronTimeZone.type,
		}, {
			intervals: ['manual', 'once', 'hourly', 'daily', 'weekdays', 'weekly', 'cron'],
			localWeekdays: true,
			excludesCloud: true,
			hour: true,
			minute: true,
			cronExpression: 'string',
			cronTimeZone: 'string',
		});
	});

	test('configureAutomation creates weekdays with a local time', async () => {
		const automationService = new FakeAutomationService();
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(createSession({ workspace: FOLDER })), createConfigurationService());
		const result = await invoke(tool, {
			name: 'Weekday review',
			prompt: 'Review changes',
			schedule: { interval: 'weekdays', scheduleHour: 8, scheduleMinute: 17 },
		});
		assert.deepStrictEqual({
			status: JSON.parse(getText(result)).status,
			schedules: automationService.created.map(automation => automation.schedule),
		}, {
			status: 'created',
			schedules: [{ interval: 'weekdays', scheduleHour: 8, scheduleMinute: 17, scheduleDay: 1 }],
		});
	});

	test('configureAutomation preserves local time when changing to weekdays and on partial weekday updates', async () => {
		const existing = createAutomation({ schedule: { interval: 'weekly', scheduleHour: 16, scheduleMinute: 23, scheduleDay: 4 } });
		const weekday = createAutomation({ id: 'weekday-review', schedule: { ...existing.schedule, interval: 'weekdays' } });
		const automationService = new FakeAutomationService([existing, weekday]);
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), createConfigurationService());
		const results = [
			await invoke(tool, { automationId: existing.id, schedule: { interval: 'weekdays' } }),
			await invoke(tool, { automationId: weekday.id, schedule: { scheduleMinute: 45 } }),
			await invoke(tool, { automationId: weekday.id, name: 'Renamed' }),
		];
		assert.deepStrictEqual({
			statuses: results.map(result => JSON.parse(getText(result)).status),
			updates: automationService.updated,
		}, {
			statuses: ['updated', 'updated', 'updated'],
			updates: [
				{ id: existing.id, patch: { schedule: { ...existing.schedule, interval: 'weekdays' } } },
				{ id: weekday.id, patch: { schedule: { ...weekday.schedule, scheduleMinute: 45 } } },
				{ id: weekday.id, patch: { name: 'Renamed' } },
			],
		});
	});

	test('configureAutomation rejects invalid weekday schedule inputs before writing', async () => {
		const existing = createAutomation({ schedule: { interval: 'weekdays', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 } });
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(createSession({ workspace: FOLDER })), createConfigurationService());
		for (const fields of [{ scheduleHour: 24 }, { scheduleMinute: -1 }, { scheduleMinute: 1.5 }, { scheduleDay: 7 }, { timeZone: 'UTC' }, { interval: 'weekday' }]) {
			const schedule = { interval: 'weekdays', ...fields };
			for (const parameters of [
				{ name: 'Review', prompt: 'Review changes', schedule },
				{ automationId: existing.id, schedule },
			]) {
				const result = await invoke(tool, parameters);
				assert.strictEqual(typeof result.toolResultError, 'string');
			}
		}
		assert.deepStrictEqual({ created: automationService.created, updated: automationService.updated }, { created: [], updated: [] });
	});

	test('configureAutomation creates from the invoking chat target and returns clickable result data', async () => {
		const automationService = new FakeAutomationService();
		const target: AutomationTarget = {
			kind: 'quickChat',
			providerId: 'local-agent-host',
			sessionTypeId: 'copilot',
		};
		const schedule: IAutomationSchedule = { interval: 'daily', scheduleHour: 8, scheduleMinute: 30, scheduleDay: 1 };
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ quickChat: true }), true),
			createConfigurationService(),
		);

		const result = await invoke(tool, {
			name: 'Morning review',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily', scheduleHour: 8, scheduleMinute: 30 },
			enabled: true,
		}, CHAT_RESOURCE);

		assert.deepStrictEqual({
			created: automationService.created,
			status: JSON.parse(getText(result)).status,
			toolSpecificData: result.toolSpecificData,
		}, {
			created: [{
				name: 'Morning review',
				prompt: 'Review open pull requests',
				schedule,
				target,
				enabled: true,
			}],
			status: 'created',
			toolSpecificData: {
				kind: 'automationConfigured',
				automationId: 'created-automation',
				automationName: 'Morning review',
				operation: 'created',
			},
		});
	});

	test('configureAutomation creates end-date conditions and accepts an empty array', async () => {
		const automationService = new FakeAutomationService();
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ quickChat: true }), true),
			createConfigurationService(),
		);

		await invoke(tool, {
			name: 'Limited',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily' },
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
		}, CHAT_RESOURCE);
		await invoke(tool, {
			name: 'Unlimited',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily' },
			disableConditions: [],
		}, CHAT_RESOURCE);

		assert.deepStrictEqual(automationService.created, [
			{
				name: 'Limited',
				prompt: 'Review open pull requests',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilot' },
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
			},
			{
				name: 'Unlimited',
				prompt: 'Review open pull requests',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilot' },
				disableConditions: [],
			},
		]);
	});

	for (const { name, schedule, disableConditions } of [
		{
			name: 'hourly runs until an end date',
			schedule: { interval: 'hourly' as const },
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
		},
		{
			name: 'daily at 9am until a final date',
			schedule: { interval: 'daily' as const, scheduleHour: 9, scheduleMinute: 0 },
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-11T00:00:00-08:00' }],
		},
		{
			name: 'cron runs until an end date',
			schedule: { interval: 'cron' as const, cronExpression: '*/5 * * * MON-FRI', cronTimeZone: 'UTC' },
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-11T00:00:00Z' }],
		},
	]) {
		test(`configureAutomation supports ${name}`, async () => {
			const automationService = new FakeAutomationService();
			const tool = createConfigureAutomationTool(
				automationService,
				new FakeSessionsManagementService(createSession({ quickChat: true }), true),
				createConfigurationService(),
			);
			const result = await invoke(tool, {
				name,
				prompt: 'Review open pull requests',
				schedule,
				disableConditions,
			}, CHAT_RESOURCE);
			const response = JSON.parse(getText(result));
			assert.deepStrictEqual({
				error: result.toolResultError,
				created: automationService.created,
				status: response.status,
				returnedConditions: response.automation.disableConditions,
			}, {
				error: undefined,
				created: [{
					name,
					prompt: 'Review open pull requests',
					schedule: { scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1, ...schedule },
					target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilot' },
					disableConditions,
				}],
				status: 'created',
				returnedConditions: disableConditions,
			});
		});
	}

	test('configureAutomation validates cron schedules with the host parser', async () => {
		const service = new FakeAutomationService();
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService());
		const expressions = ['*/2 * * * *', '20-59/15 * * * *'];
		const statuses = [];
		for (const cronExpression of expressions) {
			const valid = await invoke(tool, {
				name: 'Cron review', prompt: 'Review changes',
				schedule: { interval: 'cron', cronExpression, cronTimeZone: 'UTC' },
			}, CHAT_RESOURCE);
			statuses.push(JSON.parse(getText(valid)).status);
		}
		const invalid = await invoke(tool, {
			name: 'Cron review', prompt: 'Review changes',
			schedule: { interval: 'cron', cronExpression: '0 24 * * *' },
		}, CHAT_RESOURCE);
		assert.deepStrictEqual({
			statuses,
			schedules: service.created.map(automation => automation.schedule),
			error: getText(invalid).includes('Hour value is outside 0-23'),
		}, {
			statuses: ['created', 'created'],
			schedules: expressions.map(cronExpression => ({ interval: 'cron', cronExpression, cronTimeZone: 'UTC', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 })),
			error: true,
		});
	});

	test('configureAutomation preserves cron fields on partial updates and removes them for presets', async () => {
		const schedule: IAutomationSchedule = { interval: 'cron', cronExpression: '  */2  * * * MON-FRI  ', cronTimeZone: 'Europe/Berlin', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
		const changes = [
			{ name: 'Renamed' },
			{ name: 'Renamed', schedule },
			{ schedule: { cronExpression: '*/3 * * * MON-FRI' } },
			{ schedule: { cronTimeZone: 'UTC' } },
			{ schedule: { interval: 'daily', scheduleHour: 8 } },
		];
		const results = [];
		for (const change of changes) {
			const existing = createAutomation({ schedule });
			const service = new FakeAutomationService([existing]);
			const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(undefined), createConfigurationService());
			const result = await invoke(tool, { automationId: existing.id, ...change });
			results.push({ status: JSON.parse(getText(result)).status, patch: service.updated[0]?.patch });
		}
		assert.deepStrictEqual(results, [
			{ status: 'updated', patch: { name: 'Renamed' } },
			{ status: 'updated', patch: { name: 'Renamed', schedule } },
			{ status: 'updated', patch: { schedule: { ...schedule, cronExpression: '*/3 * * * MON-FRI' } } },
			{ status: 'updated', patch: { schedule: { ...schedule, cronTimeZone: 'UTC' } } },
			{ status: 'updated', patch: { schedule: { interval: 'daily', scheduleHour: 8, scheduleMinute: 0, scheduleDay: 0 } } },
		]);
	});

	test('configureAutomation rejects starting-value steps before approval or mutation', async () => {
		const existing = createAutomation();
		const service = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), true), createConfigurationService());
		const results = [];
		for (const identity of [{ name: 'Cron', prompt: 'Review changes' }, { automationId: existing.id }]) {
			const parameters = { ...identity, schedule: { interval: 'cron', cronExpression: '20/15 * * * *' } };
			const result = await invoke(tool, parameters, CHAT_RESOURCE);
			results.push({ error: !!result.toolResultError, message: getText(result).includes('steps require \'*\' or a range') });
			await assert.rejects(tool.prepareToolInvocation({ toolCallId: 'cron-starting-step', parameters, chatSessionResource: SESSION_RESOURCE }, CancellationToken.None), /steps require '\*' or a range/);
		}
		assert.deepStrictEqual({ results, creates: service.created, updates: service.updated }, {
			results: [{ error: true, message: true }, { error: true, message: true }], creates: [], updates: [],
		});
	});

	test('configureAutomation rejects missing cron expressions and invalid time zones without mutation', async () => {
		const service = new FakeAutomationService();
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true })), createConfigurationService());
		const rejected = [];
		for (const fields of [{}, { cronExpression: ' ' }, { cronExpression: '*/2 * * * *', cronTimeZone: 'Invalid/Zone' }]) {
			const result = await invoke(tool, { name: 'Cron', prompt: 'Review', schedule: { interval: 'cron', ...fields } });
			rejected.push({ error: !!result.toolResultError, missingExpression: getText(result).includes('"schedule.cronExpression" is required for cron schedules.') });
		}
		assert.deepStrictEqual({ rejected, creates: service.created }, {
			rejected: [{ error: true, missingExpression: true }, { error: true, missingExpression: false }, { error: true, missingExpression: false }], creates: [],
		});
	});

	test('configureAutomation rejects Cloud cron creation and updates before approval or mutation', async () => {
		const existing = createAutomation({
			target: { kind: 'workspace', folderUri: FOLDER, providerId: 'cloud', sessionTypeId: 'cloud', isolation: { kind: 'default' } },
		});
		const service = new class extends FakeAutomationService {
			override getProviderConfiguration(providerId?: string) { return providerId === 'cloud' ? this.configuration : undefined; }
		}([existing]);
		service.configuration = upcastPartial<IAutomationProviderConfiguration>({ sessionTypes: ['cloud'], timeZone: 'UTC' });
		const tool = createConfigureAutomationTool(service, new FakeSessionsManagementService(createSession({ quickChat: true }), false, [providerSessionType('cloud', 'cloud')]), createConfigurationService());
		const schedule = { interval: 'cron', cronExpression: '*/2 * * * *', cronTimeZone: 'UTC' };
		const inputs = [
			{ name: 'Cloud cron', prompt: 'Review changes', schedule, target: { kind: 'workspace', folderUri: FOLDER.toString(), providerId: 'cloud', sessionTypeId: 'cloud' } },
			{ name: 'Inferred Cloud cron', prompt: 'Review changes', schedule, target: { kind: 'workspace', folderUri: FOLDER.toString(), sessionTypeId: 'cloud' } },
			{ automationId: existing.id, schedule },
		];
		const results = [];
		for (const parameters of inputs) {
			const result = await invoke(tool, parameters);
			results.push({ error: !!result.toolResultError, message: getText(result).includes('Cron schedules are not supported by Cloud automations.') });
			await assert.rejects(tool.prepareToolInvocation({ toolCallId: 'cron-cloud', parameters, chatSessionResource: SESSION_RESOURCE }, CancellationToken.None), /Cron schedules are not supported by Cloud automations\./);
		}
		assert.deepStrictEqual({ results, creates: service.created, updates: service.updated }, {
			results: [{ error: true, message: true }, { error: true, message: true }, { error: true, message: true }], creates: [], updates: [],
		});
	});

	test('configureAutomation rejects a current session without an available Automation authority', async () => {
		const automationService = new FakeAutomationService();
		automationService.available = false;
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(createSession({ quickChat: true })), createConfigurationService());
		const result = await invoke(tool, { name: 'Review', prompt: 'Review changes', schedule: { interval: 'manual' } });
		assert.match(getText(result), /does not support automations/);
		assert.deepStrictEqual(automationService.created, []);
	});

	test('configureAutomation reports rejected cross-host edits without a success result', async () => {
		const automation = createAutomation();
		const automationService = new class extends FakeAutomationService {
			override async updateAutomationIfUnchanged(): Promise<IGuardedAutomationUpdateResult> {
				throw new AutomationUnavailableError('Duplicate the automation on the new host. The original continues scheduling until you disable it.');
			}
		}([automation]);
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined, false, [providerSessionType('another-host', 'copilot')]), createConfigurationService());
		const result = await invoke(tool, { automationId: automation.id, target: { kind: 'workspace', folderUri: FOLDER.toString(), providerId: 'another-host', sessionTypeId: 'copilot' } });
		assert.match(getText(result), /original continues scheduling/);
		assert.deepStrictEqual({ created: automationService.created, updated: automationService.updated, original: automationService.getAutomation(automation.id) }, { created: [], updated: [], original: automation });
	});

	test('configureAutomation applies a partial guarded update and returns clickable result data', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		const parameters = {
			automationId: existing.id,
			name: 'Updated review',
			schedule: { scheduleMinute: 45 },
			modelId: null,
			mode: null,
			permissionLevel: null,
		};
		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);

		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);

		assert.deepStrictEqual({
			updated: automationService.updated,
			status: JSON.parse(getText(result)).status,
			toolSpecificData: result.toolSpecificData,
		}, {
			updated: [{
				id: existing.id,
				patch: {
					name: 'Updated review',
					schedule: { ...existing.schedule, scheduleMinute: 45 },
					modelId: null,
					mode: null,
					permissionLevel: null,
				},
			}],
			status: 'updated',
			toolSpecificData: {
				kind: 'automationConfigured',
				automationId: existing.id,
				automationName: 'Updated review',
				operation: 'updated',
			},
		});
	});

	test('configureAutomation updates and clears end dates', async () => {
		const existing = createAutomation({ disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-02-01T00:00:00Z' }] });
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);

		const limitedResult = await invoke(tool, { automationId: existing.id, disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] });
		const unlimitedResult = await invoke(tool, { automationId: existing.id, disableConditions: [] });

		assert.deepStrictEqual({
			updated: automationService.updated,
			limitedAutomation: JSON.parse(getText(limitedResult)).automation,
			unlimitedAutomation: JSON.parse(getText(unlimitedResult)).automation,
		}, {
			updated: [
				{ id: existing.id, patch: { disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] } },
				{ id: existing.id, patch: { disableConditions: [] } },
			],
			limitedAutomation: {
				id: existing.id,
				name: existing.name,
				prompt: existing.prompt,
				schedule: existing.schedule,
				target: {
					kind: 'workspace',
					folderUri: FOLDER.toString(),
					providerId: 'local-agent-host',
					sessionTypeId: 'copilot',
					isolation: { kind: 'default' },
				},
				modelId: existing.modelId,
				mode: existing.mode,
				permissionLevel: existing.permissionLevel,
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
				enabled: existing.enabled,
				createdAt: NOW,
				updatedAt: NOW,
				lastRunAt: null,
				nextRunAt: existing.nextRunAt,
			},
			unlimitedAutomation: {
				id: existing.id,
				name: existing.name,
				prompt: existing.prompt,
				schedule: existing.schedule,
				target: {
					kind: 'workspace',
					folderUri: FOLDER.toString(),
					providerId: 'local-agent-host',
					sessionTypeId: 'copilot',
					isolation: { kind: 'default' },
				},
				modelId: existing.modelId,
				mode: existing.mode,
				permissionLevel: existing.permissionLevel,
				disableConditions: [],
				enabled: existing.enabled,
				createdAt: NOW,
				updatedAt: NOW,
				lastRunAt: null,
				nextRunAt: existing.nextRunAt,
			},
		});
	});

	test('configureAutomation reports persisted, blocked, and failed outcomes without identifiers', async () => {
		const telemetryService = new TestDataTelemetryService();
		const sessionsManagementService = new FakeSessionsManagementService(createSession({ workspace: FOLDER }));
		const configurationService = createConfigurationService();
		await invoke(createConfigureAutomationTool(
			new FakeAutomationService(),
			sessionsManagementService,
			configurationService,
			telemetryService,
		), {
			name: 'Morning review',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily' },
		}, SESSION_RESOURCE);

		const cancellation = new CancellationTokenSource();
		cancellation.cancel();
		await invoke(createConfigureAutomationTool(
			new FakeAutomationService(),
			sessionsManagementService,
			configurationService,
			telemetryService,
		), {}, SESSION_RESOURCE, cancellation.token);

		const failingService = new class extends FakeAutomationService {
			override createAutomation(): Promise<IAutomationDescriptor> {
				throw new Error('storage unavailable');
			}
		}();
		await assert.rejects(invoke(createConfigureAutomationTool(
			failingService,
			sessionsManagementService,
			configurationService,
			telemetryService,
		), {
			name: 'Morning review',
			prompt: 'Review open pull requests',
			schedule: { interval: 'daily' },
		}, SESSION_RESOURCE), /storage unavailable/);

		assert.deepStrictEqual(telemetryService.events.map(event => ({ name: event.name, data: event.data })), [
			{ name: 'automation.configureOutcome', data: { operation: 'create', outcome: 'created' } },
			{ name: 'automation.configureOutcome', data: { operation: 'unknown', outcome: 'blocked' } },
			{ name: 'automation.configureOutcome', data: { operation: 'create', outcome: 'failed' } },
		]);
	});

	test('configureAutomation accepts a provider mode returned by listAutomations', async () => {
		const existing = createAutomation({ mode: 'autopilot' });
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		const parameters = {
			automationId: existing.id,
			mode: 'autopilot',
		};
		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);

		await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);

		assert.deepStrictEqual(automationService.updated, [{
			id: existing.id,
			patch: { mode: 'autopilot' },
		}]);
	});

	test('configureAutomation updates the complete provider session template', async () => {
		const existing = createAutomation({
			sessionTemplate: {
				modelId: 'old-model',
				config: { mode: 'interactive', providerOption: false },
			},
		});
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		const sessionTemplate = {
			modelId: 'new-model',
			modelConfiguration: { thinkingLevel: 'low', contextSize: 200_000, futureOption: null },
			agent: { uri: 'file:///agents/reviewer.agent.md' },
			config: {
				mode: 'plan',
				autoApprove: 'assisted',
				providerOption: { enabled: true },
			},
		};

		await invoke(tool, {
			automationId: existing.id,
			sessionTemplate,
		});

		assert.deepStrictEqual(automationService.updated, [{
			id: existing.id,
			patch: { sessionTemplate },
		}]);
	});

	test('listAutomations preserves model options for a configureAutomation round-trip', async () => {
		const sessionTemplate = { modelId: 'model', modelConfiguration: { thinkingLevel: 'low', futureOption: true } };
		const existing = createAutomation({ sessionTemplate });
		const automationService = new FakeAutomationService([existing]);
		const configurationService = createConfigurationService();
		const listed = await invoke(createListAutomationsTool(automationService, configurationService), {});
		const returnedTemplate = JSON.parse(getText(listed))[0].automations[0].sessionTemplate;
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), configurationService);
		await invoke(tool, { automationId: existing.id, sessionTemplate: returnedTemplate });

		assert.deepStrictEqual(automationService.updated, [{ id: existing.id, patch: { sessionTemplate } }]);
	});

	test('configureAutomation validates and bounds model-specific configuration', async () => {
		const automationService = new FakeAutomationService();
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), createConfigurationService());
		const errors: IToolResult['toolResultError'][] = [];
		for (const sessionTemplate of [
			{ modelConfiguration: { thinkingLevel: 'low' } },
			{ modelId: 'model', modelConfiguration: { nested: { value: true } } },
			{ modelId: 'model', modelConfiguration: { value: Number.POSITIVE_INFINITY } },
			{ modelId: 'model', modelConfiguration: { value: 'x'.repeat(70_000) } },
			{ modelId: 'model', modelConfiguration: Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [index, null])) },
		]) {
			const result = await invoke(tool, {
				name: 'Invalid model configuration',
				prompt: 'Do not save',
				schedule: { interval: 'manual' },
				target: { kind: 'workspace', folderUri: FOLDER.toString() },
				sessionTemplate,
			});
			errors.push(result.toolResultError);
		}

		assert.deepStrictEqual({ errors, created: automationService.created }, {
			errors: [
				'"sessionTemplate.modelConfiguration" requires "sessionTemplate.modelId".',
				'"sessionTemplate.modelConfiguration" must contain only JSON primitive values.',
				'"sessionTemplate.modelConfiguration.value" must be JSON-safe.',
				'"sessionTemplate.modelConfiguration" must not exceed 65536 characters.',
				'"sessionTemplate.modelConfiguration" must not contain more than 10000 values.',
			],
			created: [],
		});
	});

	test('configureAutomation reports legacy alias updates to a canonical template as input errors', async () => {
		const existing = createAutomation({
			sessionTemplate: {
				modelId: 'model',
				config: { mode: 'interactive', autoApprove: 'default' },
			},
		});
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);

		const result = await invoke(tool, {
			automationId: existing.id,
			permissionLevel: 'autoApprove',
		});

		assert.deepStrictEqual({
			error: result.toolResultError,
			updates: automationService.updated,
		}, {
			error: 'Legacy "modelId", "mode", and "permissionLevel" aliases cannot update an automation with a canonical session template. Pass the complete updated "sessionTemplate" returned by listAutomations.',
			updates: [],
		});
	});

	test('configureAutomation surfaces authority changes detected during the guarded update', async () => {
		const existing = createAutomation();
		const automationService = new class extends FakeAutomationService {
			override async updateAutomationIfUnchanged(): Promise<IGuardedAutomationUpdateResult> {
				throw new AutomationSessionTemplateAuthorityError();
			}
		}([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);

		const result = await invoke(tool, {
			automationId: existing.id,
			permissionLevel: 'autoApprove',
		});

		assert.strictEqual(result.toolResultError, 'A canonical Automation session template cannot be updated through legacy configuration aliases.');
	});

	test('configureAutomation rejects editable changes made while awaiting approval', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		const parameters = { automationId: existing.id, name: 'Proposed name' };
		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		automationService.automations.set([
			{ ...existing, prompt: 'Changed in another window', updatedAt: '2026-01-01T00:01:00.000Z' },
		], undefined);

		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);

		assert.deepStrictEqual({
			error: result.toolResultError,
			updated: automationService.updated,
		}, {
			error: 'Automation "automation-1" changed before the update was applied. Call listAutomations to refresh it before proposing new changes. No changes were made.',
			updated: [],
		});
	});

	test('configureAutomation permits runtime metadata changes while awaiting approval', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		const parameters = { automationId: existing.id, name: 'Proposed name' };
		const prepared = await tool.prepareToolInvocation!({
			parameters,
			toolCallId: 'update-call',
			chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		automationService.automations.set([{
			...existing,
			updatedAt: '2026-01-01T00:01:00.000Z',
			lastRunAt: '2026-01-01T00:01:00.000Z',
			nextRunAt: '2026-01-02T09:00:00.000Z',
		}], undefined);

		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);

		assert.deepStrictEqual({
			status: JSON.parse(getText(result)).status,
			updated: automationService.updated,
		}, {
			status: 'updated',
			updated: [{ id: existing.id, patch: { name: 'Proposed name' } }],
		});
	});

	for (const target of [
		{ kind: 'workspace', folderUri: 'file:///another-workspace', providerId: 'local-agent-host', sessionTypeId: 'copilot', isolation: 'folder' },
		{ kind: 'workspace', folderUri: FOLDER.toString(), providerId: 'local-agent-host', sessionTypeId: 'claude', isolation: 'worktree', branch: 'main' },
		{ kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'claude' },
	]) {
		test(`configureAutomation updates ${target.kind}/${target.sessionTypeId} on an update-only host`, async () => {
			const existing = createAutomation();
			const automationService = new FakeAutomationService([existing]);
			automationService.creationAllowed = false;
			const candidates = [providerSessionType('local-agent-host', 'copilot', true), providerSessionType('local-agent-host', 'claude', true)];
			const tool = createConfigureAutomationTool(
				automationService, new FakeSessionsManagementService(undefined, false, candidates, candidates), createConfigurationService(),
			);
			const result = await invoke(tool, { automationId: existing.id, target });
			const [update] = automationService.updated;
			assert.deepStrictEqual({
				error: result.toolResultError,
				status: JSON.parse(getText(result)).status,
				updates: automationService.updated.length,
				creates: automationService.created.length,
				owner: update?.patch.target?.providerId,
				agent: update?.patch.target?.sessionTypeId,
				targetKind: update?.patch.target?.kind,
			}, {
				error: undefined, status: 'updated', updates: 1, creates: 0,
				owner: 'local-agent-host', agent: target.sessionTypeId, targetKind: target.kind,
			});
		});
	}

	test('configureAutomation rejects new definitions and unsupported edits on an update-only host', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		automationService.creationAllowed = false;
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ quickChat: true }), false, [], [providerSessionType('local-agent-host', 'copilot')]),
			createConfigurationService(),
		);
		const created = await invoke(tool, { name: 'New', prompt: 'Review', schedule: { interval: 'manual' } });
		automationService.updatesAllowed = false;
		const updated = await invoke(tool, { automationId: existing.id, target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilot' } });
		assert.deepStrictEqual({
			creationRejected: created.toolResultError !== undefined,
			updateRejected: updated.toolResultError !== undefined,
			created: automationService.created, updated: automationService.updated,
		}, { creationRejected: true, updateRejected: true, created: [], updated: [] });
	});

	test('configureAutomation rejects malformed conditions and duplicate kinds before mutation', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ quickChat: true }), false, [], [providerSessionType('local-agent-host', 'copilot')]),
			createConfigurationService(),
		);
		for (const disableConditions of [
			null, {}, [{ kind: 'unknown' }], [{ kind: 'afterRuns', max: 0 }],
			[{ kind: 'maxRuns', maxRuns: 4 }],
			[{ kind: 'finalDate', finalDate: '2026-10-01T00:00:00Z' }],
			[{ kind: 'afterRuns', max: 4, afterRuns: 4 }],
			[{ kind: 'afterDate', date: '2026-10-01T00:00:00Z', afterDate: '2026-10-01T00:00:00Z' }],
			[{ kind: 'afterDate', date: '2026-02-30T00:00:00Z' }],
			[{ kind: 'afterRuns', max: 3 }, { kind: 'afterRuns', max: 3 }],
			[{ kind: 'afterDate', date: '2026-10-01T00:00:00Z' }, { kind: 'afterDate', date: '2026-11-01T00:00:00Z' }],
		]) {
			const createResult = await invoke(tool, { name: 'Invalid', prompt: 'Do not save', schedule: { interval: 'manual' }, disableConditions });
			const updateResult = await invoke(tool, { automationId: existing.id, disableConditions });
			assert.deepStrictEqual([!!createResult.toolResultError, !!updateResult.toolResultError], [true, true]);
		}
		assert.deepStrictEqual([automationService.created, automationService.updated], [[], []]);
	});

	test('configureAutomation reports stale approval before target authority or availability failures', async () => {
		const existing = createAutomation();
		const automationService = new FakeAutomationService([existing]);
		automationService.creationAllowed = false;
		const tool = createConfigureAutomationTool(automationService, new FakeSessionsManagementService(undefined), createConfigurationService());
		const parameters = {
			automationId: existing.id,
			target: { kind: 'quickChat', providerId: 'another-host', sessionTypeId: 'copilot' },
		};
		const prepared = await tool.prepareToolInvocation({
			parameters, toolCallId: 'update-call', chatSessionResource: SESSION_RESOURCE,
		}, CancellationToken.None);
		automationService.automations.set([{ ...existing, name: 'Changed elsewhere' }], undefined);
		const result = await invoke(tool, parameters, SESSION_RESOURCE, CancellationToken.None, undefined, prepared.toolSpecificData);
		assert.match(getText(result), /changed before the update was applied/);
		assert.deepStrictEqual(automationService.updated, []);
	});

	test('configureAutomation validates explicit targets before writing', async () => {
		const automationService = new FakeAutomationService();
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(
				undefined,
				false,
				[providerSessionType('local-agent-host', 'copilot', false)],
			),
			createConfigurationService(),
		);

		const result = await invoke(tool, {
			name: 'Invalid worktree',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target: {
				kind: 'workspace',
				folderUri: FOLDER.toString(),
				providerId: 'local-agent-host',
				sessionTypeId: 'copilot',
				isolation: 'worktree',
				branch: 'main',
			},
		});

		assert.deepStrictEqual({
			error: result.toolResultError,
			created: automationService.created,
		}, {
			error: 'Session type "copilot" does not support worktree isolation.',
			created: [],
		});
	});

	test('configureAutomation rechecks cancellation immediately before writing', async () => {
		const automationService = new FakeAutomationService();
		const tokenSource = new CancellationTokenSource();
		tokenSource.cancel();
		const tool = createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ workspace: FOLDER })),
			createConfigurationService(),
		);

		const result = await invoke(tool, {
			name: 'Cancelled',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
		}, SESSION_RESOURCE, tokenSource.token);
		tokenSource.dispose();

		assert.deepStrictEqual({
			result: JSON.parse(getText(result)),
			created: automationService.created,
		}, {
			result: {
				status: 'cancelled',
				message: 'The automation change was cancelled. No changes were made.',
			},
			created: [],
		});
	});

	test('configureAutomation rechecks the feature setting immediately before writing', async () => {
		const automationService = new FakeAutomationService();
		const configurationService = createConfigurationService();
		const sessionsManagementService = new FakeSessionsManagementService(
			undefined,
			false,
			[providerSessionType('local-agent-host', 'copilot')],
		);
		sessionsManagementService.beforeGetFolderSessionTypes = () => configurationService.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, false);
		const tool = createConfigureAutomationTool(automationService, sessionsManagementService, configurationService);

		const result = await invoke(tool, {
			name: 'Disabled',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target: {
				kind: 'workspace',
				folderUri: FOLDER.toString(),
				providerId: 'local-agent-host',
				sessionTypeId: 'copilot',
				isolation: 'default',
			},
		});

		assert.deepStrictEqual({
			error: result.toolResultError,
			created: automationService.created,
		}, {
			error: 'Automations are disabled.',
			created: [],
		});
	});

	test('configureAutomation rejects stale IDs and malformed targets', async () => {
		const tool = createConfigureAutomationTool(
			new FakeAutomationService(),
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);

		const staleResult = await invoke(tool, { automationId: 'missing', name: 'Updated' });
		const malformedTargetResult = await invoke(tool, {
			name: 'Invalid target',
			prompt: 'Do not save',
			schedule: { interval: 'weekly' },
			target: {
				kind: 'workspace',
				folderUri: 'not-an-absolute-uri',
				isolation: 'worktree',
				branch: 'main',
			},
		});
		const mixedConfigurationResult = await invoke(tool, {
			name: 'Mixed configuration',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target: { kind: 'workspace', folderUri: FOLDER.toString() },
			mode: 'agent',
			sessionTemplate: { config: { mode: 'plan' } },
		});
		const unsafeConfigurationResult = await invoke(tool, {
			name: 'Unsafe configuration',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target: { kind: 'workspace', folderUri: FOLDER.toString() },
			sessionTemplate: { config: { value: new Date(0) } },
		});
		const runtimeCountResult = await invoke(tool, {
			automationId: 'missing',
			runCount: 5,
		});
		const invalidLimitResult = await invoke(tool, {
			name: 'Invalid limit',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target: { kind: 'workspace', folderUri: FOLDER.toString() },
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterRuns, max: 3 }],
		});

		assert.deepStrictEqual({
			staleError: staleResult.toolResultError,
			targetError: malformedTargetResult.toolResultError,
			mixedConfigurationError: mixedConfigurationResult.toolResultError,
			unsafeConfigurationError: unsafeConfigurationResult.toolResultError,
			runtimeCountError: runtimeCountResult.toolResultError,
			invalidLimitError: invalidLimitResult.toolResultError,
		}, {
			staleError: 'Automation "missing" does not exist. Call listAutomations to refresh the available IDs.',
			targetError: '"target.folderUri" must be a valid absolute URI.',
			mixedConfigurationError: '"sessionTemplate" cannot be combined with legacy "modelId", "mode", or "permissionLevel" aliases.',
			unsafeConfigurationError: '"sessionTemplate.config.value" must contain only JSON values.',
			runtimeCountError: 'configureAutomation input has an unsupported "runCount" property.',
			invalidLimitError: 'Each disable condition must have kind \'afterDate\'.',
		});
	});

	test('configureAutomation bounds opaque provider configuration', async () => {
		const tool = createConfigureAutomationTool(
			new FakeAutomationService(),
			new FakeSessionsManagementService(undefined),
			createConfigurationService(),
		);
		let deeplyNested: Record<string, unknown> = {};
		for (let depth = 0; depth < 40; depth++) {
			deeplyNested = { nested: deeplyNested };
		}
		const target = { kind: 'workspace', folderUri: FOLDER.toString() };
		const deeplyNestedResult = await invoke(tool, {
			name: 'Deep configuration',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target,
			sessionTemplate: { config: deeplyNested },
		});
		const oversizedResult = await invoke(tool, {
			name: 'Large configuration',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target,
			sessionTemplate: { config: { value: 'x'.repeat(70_000) } },
		});
		const tooManyValuesResult = await invoke(tool, {
			name: 'Wide configuration',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
			target,
			sessionTemplate: { config: { values: Array.from({ length: 10_001 }, () => null) } },
		});

		assert.deepStrictEqual({
			depthBounded: typeof deeplyNestedResult.toolResultError === 'string' && deeplyNestedResult.toolResultError.includes('exceeds the maximum nesting depth of 32'),
			sizeBounded: oversizedResult.toolResultError,
			nodeCountBounded: tooManyValuesResult.toolResultError,
		}, {
			depthBounded: true,
			sizeBounded: '"sessionTemplate.config" must not exceed 65536 characters.',
			nodeCountBounded: '"sessionTemplate.config" must not contain more than 10000 values.',
		});
	});

	test('disabled Automations cannot be listed, configured, run, or deleted', async () => {
		const automationService = new FakeAutomationService([createAutomation()]);
		const configurationService = createConfigurationService(false);
		const runner = new RecordingAutomationRunner(automationService);
		const listResult = await invoke(createListAutomationsTool(automationService, configurationService), {});
		const configureResult = await invoke(createConfigureAutomationTool(
			automationService,
			new FakeSessionsManagementService(createSession({ workspace: FOLDER })),
			configurationService,
		), {
			name: 'Disabled',
			prompt: 'Do not save',
			schedule: { interval: 'manual' },
		});
		const runResult = await invoke(
			new RunAutomationTool(automationService, runner, configurationService),
			{ automationId: 'automation-1' },
		);
		const deleteResult = await invoke(
			new DeleteAutomationTool(automationService, configurationService),
			{ automationId: 'automation-1' },
			SESSION_RESOURCE,
			CancellationToken.None,
			'delete',
		);

		assert.deepStrictEqual({
			listError: listResult.toolResultError,
			configureError: configureResult.toolResultError,
			runError: runResult.toolResultError,
			deleteError: deleteResult.toolResultError,
			runCalls: runner.calls,
			deleted: automationService.deleted,
		}, {
			listError: 'Automations are disabled.',
			configureError: 'Automations are disabled.',
			runError: 'Automations are disabled.',
			deleteError: 'Automations are disabled.',
			runCalls: [],
			deleted: [],
		});
	});
});
