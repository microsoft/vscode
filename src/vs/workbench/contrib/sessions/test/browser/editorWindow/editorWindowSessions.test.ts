/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/virtualScheduling/index.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IExtensionDescription } from '../../../../../../platform/extensions/common/extensions.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { _util, ServiceIdentifier } from '../../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IOpenerService, OpenOptions } from '../../../../../../platform/opener/common/opener.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IURLService } from '../../../../../../platform/url/common/url.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { OPEN_ISSUE_ACTION_ID, OPEN_PULL_REQUEST_ACTION_ID } from '../../../common/github/types.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService } from '../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsPartService } from '../../../../../services/sessions/browser/sessionsPartService.js';
import { ISessionsNavigationService } from '../../../browser/sessionsNavigationService.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { EditorWindowAutomationToolsContribution } from '../../../browser/editorWindow/editorWindowSessions.contribution.js';
import { ChatHostOpenerService, IChatHostOpenerService } from '../../../../../services/sessions/browser/chatHostOpener.js';
import { ISessionsHostLayoutService } from '../../../../../services/sessions/browser/sessionsHostLayoutService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../../services/sessions/browser/sessionSectionOrderService.js';
import { ISessionChangesStatsCache, SessionChangesStatsCache } from '../../../../../services/sessions/common/sessionChangesStatsCache.js';
import { IAutomationRunner, IAutomationRunOperation } from '../../../../chat/common/automations/automationRunner.js';
import { AutomationCatalogueState, IAutomationService } from '../../../../chat/common/automations/automationService.js';
import { IAutomationDescriptor } from '../../../../chat/common/automations/automation.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../chat/common/automations/automationsEnabled.js';
import { ILanguageModelToolsService, IToolData, IToolImpl } from '../../../../chat/common/tools/languageModelToolsService.js';
import { IAgentsViewProvidersService } from '../../../browser/agentsView/agentsViewProviders.js';
import { AutomationRunner } from '../../../browser/automations/automationRunner.js';
import { ConfigureAutomationToolId, DeleteAutomationToolId, ListAutomationsToolId, RunAutomationToolId } from '../../../browser/automations/automationTools.js';
import { ProviderAutomationService } from '../../../browser/automations/providerAutomationService.js';
import { AgentHostFilterService } from '../../../browser/agentHostFilterService.js';
import { AgentsWindowExtensionSuggestionsService, IAgentsWindowExtensionSuggestionsService } from '../../../browser/agentsWindowExtensionSuggestions.js';
import { AICustomizationMcpServerCountService, IAICustomizationMcpServerCountService } from '../../../browser/customizationMcpServerCount.js';
import { ICustomViewService } from '../../../browser/customView.js';
import { DefaultSessionRepositoryPicker } from '../../../browser/defaultSessionRepositoryPicker.js';
import { DefaultSessionsListPresentation } from '../../../browser/defaultSessionsListPresentation.js';
import { IPullRequestIconCache, PullRequestIconCache } from '../../../browser/github/pullRequestIconCache.js';
import { IPinnedCanvasService } from '../../../browser/pinnedCanvases.js';
import { SessionComparisonService } from '../../../browser/sessionComparisonService.js';
import { ISessionGroupsService, SessionGroupsService } from '../../../browser/sessionGroupsService.js';
import { ISessionLabelsService, SessionLabelsService } from '../../../browser/sessionLabelsService.js';
import { ISessionsListViewsService, SessionsListViewsService } from '../../../browser/sessionsListViewsService.js';
import { ISessionsWindowScopeService, SessionsWindowScopeService } from '../../../browser/sessionsWindowScope.js';
import { ISessionOpenTelemetryService, SessionOpenTelemetryService } from '../../../browser/sessionOpenTelemetryService.js';
import { ISessionRepositoryPicker } from '../../../browser/sessionRepositoryPicker.js';
import { IScheduledChatsService } from '../../../browser/scheduledChatsService.js';
import { ISessionsListPresentation } from '../../../browser/sessionsListPresentation.js';
import { SessionsManagementService } from '../../../browser/sessionsManagementService.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { EditorWindowSessionsProvidersService } from '../../../browser/editorWindow/editorWindowSessionsProvidersService.js';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../../../browser/sessionsRecentWorkspacesService.js';
import { IAgentHostFilterService } from '../../../common/agentHostFilter.js';
import { ISessionComparisonService } from '../../../common/sessionComparison.js';
import { ISessionChange, ISessionsChangeEvent, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionsProvider, ISessionsProviderAutomations } from '../../../common/sessionsProvider.js';
import { EditorWindowAgentFeedbackService, EditorWindowAquariumService, EditorWindowCodeReviewService, EditorWindowCustomViewService, EditorWindowPinnedCanvasService } from '../../../browser/editorWindow/editorWindowNullServices.js';
import { ISessionsChatViewStateService, SessionsChatViewStateService } from '../../../browser/chat/chatViewStateService.js';
import { ISessionsChatBackgroundService, SessionsChatBackgroundService } from '../../../browser/chatBackgroundService.js';
import { INewSessionComposerService, NewSessionComposerService } from '../../../browser/newSessionComposerService.js';
import { IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { IAquariumService } from '../../../browser/aquarium.js';
import { ICodeReviewService } from '../../../browser/codeReviewService.js';
import { ISessionActivityBarActivityService, SessionActivityBarActivityService } from '../../../common/sessionActivityBarActivityService.js';
import { IChat, ISession } from '../../../../../services/sessions/common/session.js';
import { IDiffEditorOptionsService } from '../../../../../services/editor/common/diffEditorOptionsService.js';
import { DiffEditorOptionsService } from '../../../../../services/editor/browser/diffEditorOptionsService.js';
import { EditorWindowSessionsHostLayout } from '../../../browser/editorWindow/editorWindowSessionsHostLayout.js';

suite('Editor window sessions services', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const registered: readonly [ServiceIdentifier<unknown>, Function][] = [
		[ISessionsHostLayoutService, EditorWindowSessionsHostLayout],
		[ISessionsProvidersService, EditorWindowSessionsProvidersService],
		[ISessionsManagementService, SessionsManagementService],
		[IChatHostOpenerService, ChatHostOpenerService],
		[ISessionChangesStatsCache, SessionChangesStatsCache],
		[ISessionOpenTelemetryService, SessionOpenTelemetryService],
		[ISessionSectionOrderService, SessionSectionOrderService],
		[ISessionGroupsService, SessionGroupsService],
		[ISessionLabelsService, SessionLabelsService],
		[ISessionsListViewsService, SessionsListViewsService],
		[ISessionsWindowScopeService, SessionsWindowScopeService],
		[ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService],
		[ISessionComparisonService, SessionComparisonService],
		[IAgentHostFilterService, AgentHostFilterService],
		[ISessionRepositoryPicker, DefaultSessionRepositoryPicker],
		[ISessionsListPresentation, DefaultSessionsListPresentation],
		[IPullRequestIconCache, PullRequestIconCache],
		[IAICustomizationMcpServerCountService, AICustomizationMcpServerCountService],
		[IAgentsWindowExtensionSuggestionsService, AgentsWindowExtensionSuggestionsService],
		[ICustomViewService, EditorWindowCustomViewService],
		[IAutomationService, ProviderAutomationService],
		[IAutomationRunner, AutomationRunner],
		[IPinnedCanvasService, EditorWindowPinnedCanvasService],
		[IAgentFeedbackService, EditorWindowAgentFeedbackService],
		[IAquariumService, EditorWindowAquariumService],
		[ICodeReviewService, EditorWindowCodeReviewService],
		[ISessionsChatViewStateService, SessionsChatViewStateService],
		[ISessionsChatBackgroundService, SessionsChatBackgroundService],
		[INewSessionComposerService, NewSessionComposerService],
		[ISessionActivityBarActivityService, SessionActivityBarActivityService],
		[IDiffEditorOptionsService, DiffEditorOptionsService],
	];

	test('registers every service to be created only as it is first used', () => {
		const descriptors = getSingletonServiceDescriptors();
		assert.deepStrictEqual(
			registered.map(([id, ctor]) => {
				const own = descriptors.filter(([candidate, descriptor]) => candidate === id && descriptor.ctor === ctor);
				// The Agents window registers some of them too, the same way, where its modules load in the same run
				return { id: id.toString(), registered: own.length > 0, delayed: own.every(([, descriptor]) => descriptor.supportsDelayedInstantiation) };
			}),
			registered.map(([id]) => ({ id: id.toString(), registered: true, delayed: true })),
		);
	});

	test('none of the services depends, also through another of them, on a service only the Agents window has', () => {
		const agentsWindowOnly = new Set<ServiceIdentifier<unknown>>([ISessionsService, ISessionsNavigationService, ISessionHost, ISessionHostService, IFocusedSessionHostService, ISessionsPartService]);
		const ctors = new Map(registered);
		const dependsOnAgentsWindow = (id: ServiceIdentifier<unknown>, seen: Set<ServiceIdentifier<unknown>>): string[] => {
			const ctor = ctors.get(id);
			if (!ctor || seen.has(id)) {
				return [];
			}
			seen.add(id);
			return _util.getServiceDependencies(ctor as _util.DI_TARGET_OBJ).flatMap(({ id: dependency }) => agentsWindowOnly.has(dependency)
				? [`${id} -> ${dependency}`]
				: dependsOnAgentsWindow(dependency, seen));
		};
		assert.deepStrictEqual(registered.flatMap(([id]) => dependsOnAgentsWindow(id, new Set())), []);
	});

	test('registers automation tools that can discover providers without a sessions view', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: true });
		const tools = new Map<string, IToolImpl>();
		const provider = new class extends mock<ISessionsProvider>() {
			override readonly id = 'local';
			override readonly label = 'Local';
			override readonly automations = new class extends mock<ISessionsProviderAutomations>() {
				override readonly catalogueState = constObservable('ready' as const);
				override readonly canCreateAutomation = constObservable(true);
				override readonly automations = constObservable([]);
				override readonly enabled = undefined;
				override readonly configuration = undefined;
				override readonly historyState = undefined;
				override readonly supportsOneTimeAutomation = undefined;
			}();
		}();
		const lifecycle: string[] = [];
		let held = false;
		instantiationService.stub(IAgentsViewProvidersService, new class extends mock<IAgentsViewProvidersService>() {
			override acquire() {
				lifecycle.push('acquire');
				held = true;
				return toDisposable(() => {
					lifecycle.push('release');
					held = false;
				});
			}
		}());
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override getProviders() {
				lifecycle.push('discover');
				return held ? [provider] : [];
			}
		}());
		instantiationService.stub(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() {
			override registerTool(data: IToolData, tool: IToolImpl) {
				tools.set(data.id, tool);
				return Disposable.None;
			}
		}());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IAutomationService, new class extends mock<IAutomationService>() { }());
		instantiationService.stub(IAutomationRunner, new class extends mock<IAutomationRunner>() { }());
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() { }());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IScheduledChatsService, new class extends mock<IScheduledChatsService>() {
			override readonly enabled = constObservable(false);
			override getPendingRequests() { return []; }
		}());
		store.add(instantiationService.createInstance(EditorWindowAutomationToolsContribution));
		const list = tools.get(ListAutomationsToolId);
		assert.ok(list);
		const invoke = () => list.invoke({ callId: 'list', toolId: ListAutomationsToolId, parameters: {}, context: undefined }, async () => 0, { report() { } }, CancellationToken.None);
		const beforeUse = lifecycle.slice();
		const result = await invoke();
		const content = result.content[0];
		await configurationService.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, false);
		const disabled = await invoke();
		assert.deepStrictEqual({
			registered: [...tools.keys()],
			beforeUse,
			lifecycle,
			catalogue: content?.kind === 'text' ? JSON.parse(content.value) : undefined,
			disabled: disabled.toolResultError,
		}, {
			registered: ['vscode_listAutomations', 'vscode_configureAutomation', 'vscode_runAutomation', 'vscode_deleteAutomation'],
			beforeUse: [],
			lifecycle: ['acquire', 'discover', 'release'],
			catalogue: [{ providerId: 'local', providerLabel: 'Local', state: 'ready', canCreateAutomation: true, automations: [] }],
			disabled: 'Automations are disabled.',
		});
	});

	function createColdAutomationTools({ withCloud = false, sessionsListed = true } = {}) {
		const instantiationService = store.add(new TestInstantiationService());
		const tools = new Map<string, IToolImpl>();
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const onDidChangeSession = store.add(new Emitter<readonly ISessionChange[]>());
		const catalogueState = observableValue<AutomationCatalogueState>('catalogue', 'loading');
		const cloudCatalogueState = observableValue<AutomationCatalogueState>('cloudCatalogue', 'loading');
		let localRegistered = true;
		const automations = observableValue<readonly IAutomationDescriptor[]>('automations', []);
		const completion = new DeferredPromise<void>();
		const automation: IAutomationDescriptor = {
			id: 'automation-1', name: 'Review', prompt: 'Review the code',
			target: { kind: 'quickChat', providerId: 'local', sessionTypeId: 'copilot' },
			schedule: { interval: 'manual', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
			enabled: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
		};
		let holds = 0;
		let deleted = false;
		let running = false;
		const provider = new class extends mock<ISessionsProvider>() {
			override readonly id = 'local';
			override readonly automations = new class extends mock<ISessionsProviderAutomations>() {
				override readonly catalogueState = catalogueState;
				override readonly automations = automations;
				override readonly enabled = undefined;
			}();
		}();
		const cloud = new class extends mock<ISessionsProvider>() {
			override readonly id = 'cloud';
			override readonly automations = new class extends mock<ISessionsProviderAutomations>() {
				override readonly catalogueState = cloudCatalogueState;
				override readonly automations = constObservable([]);
				override readonly enabled = undefined;
			}();
		}();
		const currentSession = new class extends mock<ISession>() {
			override readonly providerId = 'local';
			override readonly sessionType = 'copilot';
			override readonly resource = URI.parse('test:/session');
			override readonly isQuickChat = constObservable(true);
		}();
		const currentChat = new class extends mock<IChat>() {
			override readonly resource = URI.parse('test:/chat');
		}();
		instantiationService.stub(IAgentsViewProvidersService, new class extends mock<IAgentsViewProvidersService>() {
			override acquire() {
				holds++;
				return toDisposable(() => {
					if (--holds === 0) {
						transaction(tx => {
							automations.set([], tx);
							catalogueState.set('loading', tx);
						});
						if (running && !completion.isSettled) {
							void completion.error(new CancellationError());
						}
					}
				});
			}
		}());
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProviders() { return holds ? [...localRegistered ? [provider] : [], ...withCloud ? [cloud] : []] : []; }
		}());
		instantiationService.stub(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() {
			override registerTool(data: IToolData, tool: IToolImpl) {
				tools.set(data.id, tool);
				return Disposable.None;
			}
		}());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: true }));
		instantiationService.stub(IAutomationService, new class extends mock<IAutomationService>() {
			override getAutomation(id: string) { return automations.get().find(automation => automation.id === id); }
			override getActiveRunFor() { return undefined; }
			override supportsDeleteHistoryChoice() { return false; }
			override canRunAutomation() { return true; }
			override canDeleteAutomation() { return true; }
			override async deleteAutomation() { deleted = true; }
		}());
		instantiationService.stub(IAutomationRunner, new class extends mock<IAutomationRunner>() {
			override runOnce(): IAutomationRunOperation {
				running = true;
				const sessionResource = URI.parse('test:/run');
				return {
					whenDispatched: Promise.resolve({
						kind: 'started',
						run: { id: 'run-1', automationId: automation.id, status: 'running', trigger: 'manual', startedAt: automation.createdAt, sessionResource },
						sessionResource,
					}),
					whenCompleted: completion.p,
				};
			}
		}());
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override readonly onDidChangeSession = onDidChangeSession.event;
			override getSession(resource: URI) { return sessionsListed && resource.toString() === 'test:/chat' ? currentSession : undefined; }
			override getSessionForChatResource(resource: URI) { return sessionsListed && resource.toString() === 'test:/chat' ? { session: currentSession, chat: currentChat } : undefined; }
		}());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IScheduledChatsService, new class extends mock<IScheduledChatsService>() {
			override readonly enabled = constObservable(false);
		}());
		store.add(instantiationService.createInstance(EditorWindowAutomationToolsContribution));
		return {
			catalogueState,
			cloudCatalogueState,
			removeLocal: () => { localRegistered = false; },
			listSessions: (inListingScope = true) => {
				sessionsListed = true;
				if (inListingScope) {
					onDidChangeSessions.fire({ added: [currentSession], removed: [], changed: [] });
				}
				onDidChangeSession.fire([{ session: currentSession, kind: 'added' }]);
			},
			completion,
			snapshot: () => ({ holds, deleted }),
			hydrate: () => transaction(tx => {
				automations.set([automation], tx);
				catalogueState.set('ready', tx);
			}),
			prepare: (id: string, token = CancellationToken.None, parameters: object = { automationId: automation.id }) => tools.get(id)!.prepareToolInvocation!({
				parameters, toolCallId: 'call', chatSessionResource: URI.parse('test:/chat'), originatingChatResource: URI.parse('test:/chat'),
			}, token),
			invoke: (id: string, token = CancellationToken.None, parameters: object = { automationId: automation.id }) => tools.get(id)!.invoke({
				callId: 'call', toolId: id, parameters, context: undefined,
			}, async () => 0, { report() { } }, token),
		};
	}

	test('waits for a cold catalogue both before confirmation and after idle teardown', async () => {
		const fixture = createColdAutomationTools();
		const prepared = fixture.prepare(DeleteAutomationToolId);
		const beforePrepare = fixture.snapshot();
		fixture.hydrate();
		await prepared;
		const afterPrepare = fixture.snapshot();
		const invoked = fixture.invoke(DeleteAutomationToolId);
		const beforeInvoke = fixture.snapshot();
		fixture.hydrate();
		const result = await invoked;
		assert.deepStrictEqual({ beforePrepare, afterPrepare, beforeInvoke, afterInvoke: fixture.snapshot(), error: result.toolResultError }, {
			beforePrepare: { holds: 1, deleted: false },
			afterPrepare: { holds: 0, deleted: false },
			beforeInvoke: { holds: 1, deleted: false },
			afterInvoke: { holds: 0, deleted: true },
			error: undefined,
		});
	});

	test('cancels a cold catalogue wait without mutating and releases its lease', async () => {
		const fixture = createColdAutomationTools();
		const cancellation = store.add(new CancellationTokenSource());
		const prepared = fixture.prepare(DeleteAutomationToolId, cancellation.token);
		cancellation.cancel();
		await assert.rejects(prepared, CancellationError);
		assert.deepStrictEqual(fixture.snapshot(), { holds: 0, deleted: false });
	});

	test('reports an unavailable catalogue instead of a missing automation after a bounded wait', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools();
		const start = Date.now();
		const result = await fixture.invoke(DeleteAutomationToolId);
		assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, error: result.toolResultError }, {
			holds: 0, deleted: false, elapsed: 30_000,
			error: 'Automation definitions are still loading. List automations to check provider readiness before trying again.',
		});
	}));

	for (const state of ['error', 'unavailable'] as const) {
		test(`does not treat an ${state} catalogue as a missing automation`, async () => {
			const fixture = createColdAutomationTools();
			const invoked = fixture.invoke(DeleteAutomationToolId);
			fixture.catalogueState.set(state, undefined);
			const result = await invoked;
			assert.deepStrictEqual({ ...fixture.snapshot(), error: result.toolResultError }, {
				holds: 0, deleted: false,
				error: 'Automation definitions could not be loaded from the selected Agent Host. List automations to check provider availability before trying again.',
			});
		});
	}

	test('waits only for the provider of the current session when creating there', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools({ withCloud: true });
		const start = Date.now();
		const prepared = fixture.prepare(ConfigureAutomationToolId, CancellationToken.None, {
			name: 'Review', prompt: 'Review the code', schedule: { interval: 'manual' }, target: { kind: 'currentSession' },
		});
		fixture.hydrate();
		const result = await prepared;
		assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, cloud: fixture.cloudCatalogueState.get(), title: result?.confirmationMessages?.title }, {
			holds: 0, deleted: false, elapsed: 0, cloud: 'loading', title: 'Create Automation?',
		});
	}));

	for (const explicitTarget of [true, false]) {
		for (const overlapping of [false, true]) {
			test(`waits for the providers to list the current session with ${explicitTarget ? 'an explicit' : 'an omitted'} target${overlapping ? ' and overlapping calls' : ''}`, () => runWithFakedTimers({}, async () => {
				const fixture = createColdAutomationTools({ withCloud: true, sessionsListed: false });
				const start = Date.now();
				const parameters = {
					name: 'Review', prompt: 'Review the code', schedule: { interval: 'manual' },
					...(explicitTarget ? { target: { kind: 'currentSession' } } : {}),
				};
				const prepared = Promise.all(Array.from({ length: overlapping ? 2 : 1 }, () =>
					fixture.prepare(ConfigureAutomationToolId, CancellationToken.None, parameters)));
				await timeout(1_000);
				fixture.hydrate();
				fixture.listSessions();
				const results = await prepared;
				assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, cloud: fixture.cloudCatalogueState.get(), titles: results.map(result => result?.confirmationMessages?.title) }, {
					holds: 0, deleted: false, elapsed: 1_000, cloud: 'loading', titles: overlapping ? ['Create Automation?', 'Create Automation?'] : ['Create Automation?'],
				});
			}));
		}
	}

	test('resolves a current session outside the window\'s listing scope without waiting for the timeout', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools({ withCloud: true, sessionsListed: false });
		const start = Date.now();
		const prepared = fixture.prepare(ConfigureAutomationToolId, CancellationToken.None, {
			name: 'Review', prompt: 'Review the code', schedule: { interval: 'manual' }, target: { kind: 'currentSession' },
		});
		await timeout(1_000);
		fixture.hydrate();
		fixture.listSessions(false);
		const result = await prepared;
		assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, title: result?.confirmationMessages?.title }, {
			holds: 0, deleted: false, elapsed: 1_000, title: 'Create Automation?',
		});
	}));

	test('reports a current session that no provider lists after a bounded wait', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools({ withCloud: true, sessionsListed: false });
		const start = Date.now();
		const prepared = fixture.prepare(ConfigureAutomationToolId, CancellationToken.None, {
			name: 'Review', prompt: 'Review the code', schedule: { interval: 'manual' }, target: { kind: 'currentSession' },
		});
		const error = await prepared.then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, error }, {
			holds: 0, deleted: false, elapsed: 30_000, error: 'The current session does not have a resolved automation target.',
		});
	}));

	test('reports why a request to the current chat cannot be scheduled without waiting for other providers', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools({ withCloud: true });
		const start = Date.now();
		const prepared = fixture.prepare(ConfigureAutomationToolId, CancellationToken.None, {
			name: 'Review', prompt: 'Review the code', schedule: { interval: 'once', runAt: '2099-01-01T00:00:00Z' },
		});
		fixture.hydrate();
		const error = await prepared.then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ ...fixture.snapshot(), elapsed: Date.now() - start, cloud: fixture.cloudCatalogueState.get(), error }, {
			holds: 0, deleted: false, elapsed: 0, cloud: 'loading', error: 'Send Later is disabled. Manage accepted requests in Automations.',
		});
	}));

	test('reports an automation whose provider is removed after confirmation as unavailable rather than missing', async () => {
		const fixture = createColdAutomationTools({ withCloud: true });
		fixture.cloudCatalogueState.set('ready', undefined);
		const prepared = fixture.prepare(DeleteAutomationToolId, CancellationToken.None, { automationId: ' automation-1 ' });
		fixture.hydrate();
		await prepared;
		fixture.removeLocal();
		const result = await fixture.invoke(DeleteAutomationToolId, CancellationToken.None, { automationId: ' automation-1 ' });
		assert.deepStrictEqual({ ...fixture.snapshot(), error: result.toolResultError }, {
			holds: 0, deleted: false,
			error: 'Automation definitions could not be loaded from the selected Agent Host. List automations to check provider availability before trying again.',
		});
	});

	test('retains the provider for a dispatched run beyond the idle period until completion', () => runWithFakedTimers({}, async () => {
		const fixture = createColdAutomationTools();
		const invoked = fixture.invoke(RunAutomationToolId);
		fixture.hydrate();
		await invoked;
		await timeout(61_000);
		const whileRunning = fixture.snapshot();
		await fixture.completion.complete();
		await timeout(0);
		assert.deepStrictEqual({ whileRunning, afterCompletion: fixture.snapshot() }, {
			whileRunning: { holds: 1, deleted: false },
			afterCompletion: { holds: 0, deleted: false },
		});
	}));

	test('registers the commands that the pull request and issue pills of a chat open them with', async () => {
		const opened: { resource: string; openExternal: boolean | undefined; allowContributedOpeners: boolean | string | undefined }[] = [];
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() {
			override async open(resource: URI | string, options?: OpenOptions): Promise<boolean> {
				opened.push({ resource: resource.toString(), openExternal: options?.openExternal, allowContributedOpeners: options?.allowContributedOpeners });
				return true;
			}
		});
		instantiationService.stub(IExtensionService, new class extends mock<IExtensionService>() {
			override async getExtension(): Promise<IExtensionDescription | undefined> {
				return undefined;
			}
		});
		instantiationService.stub(IURLService, new class extends mock<IURLService>() { });
		const run = async (id: string, context: object) => {
			const command = CommandsRegistry.getCommand(id);
			if (command) {
				await instantiationService.invokeFunction(accessor => command.handler(accessor, context));
			}
			return { id, registered: !!command };
		};
		const pullRequestUri = URI.parse('https://github.com/owner/repo/pull/1');
		const issueUri = URI.parse('https://github.com/owner/repo/issues/2');

		const commands = [
			await run(OPEN_PULL_REQUEST_ACTION_ID, { pullRequest: { owner: 'owner', repo: 'repo', number: 1, uri: pullRequestUri } }),
			await run(OPEN_ISSUE_ACTION_ID, { issue: { owner: 'owner', repo: 'repo', number: 2, uri: issueUri } }),
		];

		assert.deepStrictEqual({ commands, opened }, {
			commands: [{ id: OPEN_PULL_REQUEST_ACTION_ID, registered: true }, { id: OPEN_ISSUE_ACTION_ID, registered: true }],
			opened: [
				{ resource: pullRequestUri.toString(), openExternal: true, allowContributedOpeners: true },
				{ resource: issueUri.toString(), openExternal: true, allowContributedOpeners: undefined },
			],
		});
	});
});
