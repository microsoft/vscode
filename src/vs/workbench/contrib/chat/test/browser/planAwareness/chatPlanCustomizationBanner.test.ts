/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mockObject, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { createTestCodeEditor } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { IEditorService, IVisibleEditorsChangeEvent } from '../../../../../services/editor/common/editorService.js';
import { ChatPlanCustomizationBanner } from '../../../browser/planAwareness/chatPlanCustomizationBanner.js';
import { IChatPlanAwarenessService } from '../../../browser/planAwareness/chatPlanAwarenessService.js';
import { CUSTOMIZATION_HINT_SETTING_ID, IPlanSummary, PlanNudgeId } from '../../../common/planAwareness/chatPlanAwareness.js';
import { PromptsConfig } from '../../../common/promptSyntax/config/config.js';
import { PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { AgentInstructionFileType, IAgentInstructionFile, IPromptDiscoveryInfo, IPromptsService } from '../../../common/promptSyntax/service/promptsService.js';
import { MockPromptsService } from '../../common/promptSyntax/service/mockPromptsService.js';

suite('ChatPlanCustomizationBanner', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const agentsUri = URI.file('/workspace/packages/app/AGENTS.md');
	const codeUri = URI.file('/workspace/packages/app/index.ts');
	const agentEntry: IAgentInstructionFile = { uri: agentsUri, realPath: undefined, type: AgentInstructionFileType.agentsMd };
	const paidPlan: IPlanSummary = {
		paidByOrganization: true,
		planName: 'Copilot Business',
		organization: 'octo-org',
		credits: undefined,
		models: ['GPT'],
		modelIds: ['gpt'],
		modelFamilies: ['GPT'],
		hasMoreModels: false,
		harnesses: [],
	};

	function setupBanner(options?: { readonly initialPlan?: IPlanSummary | null; readonly failFirstDiscoveryInfo?: boolean }) {
		const configuration = new TestConfigurationService({ [CUSTOMIZATION_HINT_SETTING_ID]: true });
		const contextKeyService = store.add(new ContextKeyService(configuration));
		const instantiation = store.add(new TestInstantiationService());

		const agentInstructionsChanged = store.add(new Emitter<void>());
		const visibleEditorsChanged = store.add(new Emitter<IVisibleEditorsChangeEvent>());

		const calls: { readonly token: CancellationToken; readonly tokens: CancellationToken[]; readonly deferred: DeferredPromise<IAgentInstructionFile[]> }[] = [];
		let pendingTokens: CancellationToken[] = [];
		let failNextDiscoveryInfo = !!options?.failFirstDiscoveryInfo;

		const prompts = new class extends MockPromptsService {
			override readonly onDidChangeAgentInstructions = agentInstructionsChanged.event;
			override async getDiscoveryInfo(type: PromptsType, token: CancellationToken): Promise<IPromptDiscoveryInfo> {
				pendingTokens.push(token);
				if (failNextDiscoveryInfo) {
					failNextDiscoveryInfo = false;
					throw new Error('discovery failed');
				}
				return { type, files: [], durationInMillis: 0 };
			}
			override async listAgentInstructions(token: CancellationToken): Promise<IAgentInstructionFile[]> {
				pendingTokens.push(token);
				return [];
			}
			override listNestedAgentMDs(token: CancellationToken): Promise<IAgentInstructionFile[]> {
				pendingTokens.push(token);
				const deferred = new DeferredPromise<IAgentInstructionFile[]>();
				calls.push({ token, tokens: pendingTokens, deferred });
				pendingTokens = [];
				return deferred.p;
			}
		}();

		let visibleEditors: ICodeEditor[] = [];
		const setEditors = (editors: ICodeEditor[]) => {
			visibleEditors = editors;
			visibleEditorsChanged.fire({ isExplicit: true });
		};

		const plan = observableValue<IPlanSummary | undefined>('plan', options?.initialPlan === null ? undefined : (options?.initialPlan ?? paidPlan));
		const dismissed = observableValue<boolean>('dismissed', false);

		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IContextKeyService, contextKeyService);
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IAccessibilityService, new TestAccessibilityService());
		instantiation.stub(ITelemetryService, NullTelemetryService);
		instantiation.stub(IPromptsService, prompts);
		instantiation.stub(IWorkbenchAssignmentService, mockObject<IWorkbenchAssignmentService>()({
			_serviceBrand: undefined,
			onDidRefetchAssignments: Event.None,
			getTreatment: async () => undefined,
		}));
		instantiation.stub(IEditorService, upcastPartial<IEditorService>({
			get visibleTextEditorControls() { return visibleEditors; },
			get activeTextEditorControl() { return visibleEditors[0]; },
			onDidVisibleEditorsChange: visibleEditorsChanged.event,
			onDidActiveEditorChange: Event.None,
		}));
		instantiation.stub(IChatPlanAwarenessService, upcastPartial<IChatPlanAwarenessService>({
			plan,
			recentChatRequests: constObservable([]),
			developerMode: constObservable(new Set<PlanNudgeId>()),
			isDismissed: (_id, reader) => dismissed.read(reader),
			isDeveloperMode: () => false,
			isWithinLimits: () => !dismissed.get(),
			markShown: () => { },
			recordAction: () => { },
			dismiss: () => dismissed.set(true, undefined),
			openChat: async () => { },
		}));

		const agentsModel = store.add(createTextModel('# Instructions', undefined, undefined, agentsUri));
		const codeModel = store.add(createTextModel('export const x = 1;', undefined, undefined, codeUri));
		const agentsEditor = store.add(createTestCodeEditor(agentsModel));
		const codeEditor = store.add(createTestCodeEditor(codeModel));
		const addOverlaySpy = spy(agentsEditor, 'addOverlayWidget');
		const banner = store.add(instantiation.createInstance(ChatPlanCustomizationBanner));

		const isBannerVisible = () => contextKeyService.getContextKeyValue<boolean>('chatPlanCustomizationBannerVisible') === true;

		return {
			banner,
			calls,
			plan,
			addOverlaySpy,
			agentsModel,
			codeModel,
			agentsEditor,
			codeEditor,
			setEditors,
			fireAgentInstructionsChanged: () => agentInstructionsChanged.fire(),
			fireConfigChange: (key: string) => configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: section => section === key,
			}),
			dismissBanner: () => {
				const latestOverlay = addOverlaySpy.lastCall?.args[0];
				const closeItem = latestOverlay?.getDomNode().querySelector('.chat-plan-file-banner-close .action-item');
				closeItem?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			},
			isBannerVisible,
		};
	}

	test('cancels in-flight discovery, coalesces rapid bursts, and ignores stale completions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { calls, agentsEditor, setEditors, fireAgentInstructionsChanged, isBannerVisible } = setupBanner();

		setEditors([agentsEditor]);
		const initialCalls = calls.length;

		for (let i = 0; i < 20; i++) {
			fireAgentInstructionsChanged();
			await timeout(10);
		}
		setEditors([agentsEditor]);

		const allFirstTokensCanceled = calls[0].tokens.length === 6 && calls[0].tokens.every(t => t.isCancellationRequested);
		const callsBeforeSettle = calls.length;

		await timeout(300);

		calls[1]?.deferred.complete([]);
		await timeout(0);
		calls[0].deferred.complete([agentEntry]);
		await timeout(0);
		const visibleAfterStaleCompletion = isBannerVisible();

		fireAgentInstructionsChanged();
		await timeout(300);
		calls[2]?.deferred.complete([agentEntry]);
		await timeout(0);

		assert.deepStrictEqual({
			initialCalls,
			allFirstTokensCanceled,
			callsBeforeSettle,
			visibleAfterStaleCompletion,
			totalCalls: calls.length,
			thirdCallCanceled: calls[2]?.token.isCancellationRequested,
			bannerVisible: isBannerVisible(),
		}, {
			initialCalls: 1,
			allFirstTokensCanceled: true,
			callsBeforeSettle: 1,
			visibleAfterStaleCompletion: false,
			totalCalls: 3,
			thirdCallCanceled: false,
			bannerVisible: true,
		});
	}));

	test('keeps visible banner mounted mid-debounce, stays idle while closed, and invalidates stale cache', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { calls, addOverlaySpy, agentsEditor, codeEditor, setEditors, fireAgentInstructionsChanged, isBannerVisible } = setupBanner();

		setEditors([agentsEditor]);
		setEditors([codeEditor]);
		const canceledOnClose = calls[0].token.isCancellationRequested;

		calls[0].deferred.complete([agentEntry]);
		await timeout(0);

		setEditors([agentsEditor]);
		const visibleBeforeReopenScanCompletes = isBannerVisible();
		const callsOnReopen = calls.length;
		calls[1]?.deferred.complete([agentEntry]);
		await timeout(0);
		const overlaysBeforeMidDebounceUpdate = addOverlaySpy.callCount;

		fireAgentInstructionsChanged();
		await timeout(50);
		setEditors([agentsEditor, codeEditor]);
		const visibleDuringMidDebounceUpdate = isBannerVisible();
		const overlaysAfterMidDebounceUpdate = addOverlaySpy.callCount;

		setEditors([codeEditor]);
		await timeout(300);
		const callsAfterClosingMidDebounce = calls.length;

		setEditors([agentsEditor]);
		const visibleBeforeMidDebounceReopenCompletes = isBannerVisible();
		calls[2]?.deferred.complete([agentEntry]);
		await timeout(0);

		setEditors([codeEditor]);
		setEditors([agentsEditor]);
		const callsAfterCleanReopen = calls.length;
		const visibleOnCleanReopen = isBannerVisible();

		setEditors([codeEditor]);
		for (let i = 0; i < 10; i++) {
			fireAgentInstructionsChanged();
			await timeout(50);
		}
		await timeout(300);
		const callsWhileClosed = calls.length;

		setEditors([agentsEditor]);
		const visibleBeforeInvalidatedScanCompletes = isBannerVisible();
		const callsOnInvalidatedReopen = calls.length;
		calls[3]?.deferred.complete([]);
		await timeout(0);

		assert.deepStrictEqual({
			canceledOnClose,
			visibleBeforeReopenScanCompletes,
			callsOnReopen,
			overlaysBeforeMidDebounceUpdate,
			visibleDuringMidDebounceUpdate,
			overlaysAfterMidDebounceUpdate,
			callsAfterClosingMidDebounce,
			visibleBeforeMidDebounceReopenCompletes,
			callsAfterCleanReopen,
			visibleOnCleanReopen,
			callsWhileClosed,
			visibleBeforeInvalidatedScanCompletes,
			callsOnInvalidatedReopen,
			visibleAfterEmptyRefresh: isBannerVisible(),
		}, {
			canceledOnClose: true,
			visibleBeforeReopenScanCompletes: false,
			callsOnReopen: 2,
			overlaysBeforeMidDebounceUpdate: 1,
			visibleDuringMidDebounceUpdate: true,
			overlaysAfterMidDebounceUpdate: 1,
			callsAfterClosingMidDebounce: 2,
			visibleBeforeMidDebounceReopenCompletes: false,
			callsAfterCleanReopen: 3,
			visibleOnCleanReopen: true,
			callsWhileClosed: 3,
			visibleBeforeInvalidatedScanCompletes: false,
			callsOnInvalidatedReopen: 4,
			visibleAfterEmptyRefresh: false,
		});
	}));

	test('cancels scheduled and in-flight discovery on model switch, dismiss, and dispose', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const first = setupBanner();

		first.setEditors([first.agentsEditor, first.codeEditor]);
		first.codeEditor.setModel(null);
		const canceledByOtherEditorModelSwitch = first.calls[0].token.isCancellationRequested;

		first.agentsEditor.setModel(first.codeModel);
		const canceledOnModelSwitch = first.calls[0].token.isCancellationRequested;

		first.agentsEditor.setModel(first.agentsModel);
		first.calls[1]?.deferred.complete([agentEntry]);
		await timeout(0);
		const visibleBeforeDismiss = first.isBannerVisible();

		first.fireAgentInstructionsChanged();
		await timeout(50);
		first.agentsEditor.setModel(first.codeModel);
		await timeout(300);
		const callsAfterScheduledModelSwitchCancel = first.calls.length;

		first.agentsEditor.setModel(first.agentsModel);
		first.calls[2]?.deferred.complete([agentEntry]);
		await timeout(0);

		first.fireAgentInstructionsChanged();
		await timeout(250);
		const callsWhenInFlightDismissed = first.calls.length;
		first.dismissBanner();
		const canceledInFlightOnDismiss = first.calls[3]?.token.isCancellationRequested;

		first.fireAgentInstructionsChanged();
		await timeout(300);
		const callsAfterDismiss = first.calls.length;

		const second = setupBanner();
		second.setEditors([second.agentsEditor]);
		second.banner.dispose();
		const canceledInFlightOnDispose = second.calls[0].token.isCancellationRequested;
		second.calls[0].deferred.complete([agentEntry]);
		await timeout(0);

		assert.deepStrictEqual({
			canceledByOtherEditorModelSwitch,
			canceledOnModelSwitch,
			visibleBeforeDismiss,
			callsAfterScheduledModelSwitchCancel,
			callsWhenInFlightDismissed,
			canceledInFlightOnDismiss,
			visibleAfterDismiss: first.isBannerVisible(),
			callsAfterDismiss,
			canceledInFlightOnDispose,
			visibleAfterDispose: second.isBannerVisible(),
		}, {
			canceledByOtherEditorModelSwitch: false,
			canceledOnModelSwitch: true,
			visibleBeforeDismiss: true,
			callsAfterScheduledModelSwitchCancel: 2,
			callsWhenInFlightDismissed: 4,
			canceledInFlightOnDismiss: true,
			visibleAfterDismiss: false,
			callsAfterDismiss: 4,
			canceledInFlightOnDispose: true,
			visibleAfterDispose: false,
		});
	}));

	test('cancels remaining sibling searches when one discovery provider fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { calls, agentsEditor, setEditors, fireAgentInstructionsChanged, isBannerVisible } = setupBanner({ failFirstDiscoveryInfo: true });

		setEditors([agentsEditor]);
		await timeout(0);
		const siblingCanceledOnError = calls[0].token.isCancellationRequested;
		const visibleAfterError = isBannerVisible();

		fireAgentInstructionsChanged();
		await timeout(250);
		calls[1]?.deferred.complete([agentEntry]);
		await timeout(0);

		assert.deepStrictEqual({
			siblingCanceledOnError,
			visibleAfterError,
			callsAfterRecovery: calls.length,
			visibleAfterRecovery: isBannerVisible(),
		}, {
			siblingCanceledOnError: true,
			visibleAfterError: false,
			callsAfterRecovery: 2,
			visibleAfterRecovery: true,
		});
	}));

	test('debounces discovery configuration changes and ignores unrelated settings', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { calls, agentsEditor, setEditors, fireConfigChange } = setupBanner();

		setEditors([agentsEditor]);
		fireConfigChange('editor.fontSize');
		const canceledByUnrelatedConfig = calls[0].token.isCancellationRequested;

		calls[0].deferred.complete([agentEntry]);
		await timeout(0);

		fireConfigChange('editor.tabSize');
		await timeout(300);
		const callsAfterUnrelatedConfig = calls.length;

		fireConfigChange(PromptsConfig.USE_NESTED_AGENT_MD);
		await timeout(100);
		const callsBeforeDebounce = calls.length;
		await timeout(150);
		const callsAfterDiscoveryConfig = calls.length;

		fireConfigChange(PromptsConfig.USE_AGENT_MD);
		const canceledByDiscoveryConfig = calls[1]?.token.isCancellationRequested;
		await timeout(250);
		calls[2]?.deferred.complete([agentEntry]);
		await timeout(0);

		assert.deepStrictEqual({
			canceledByUnrelatedConfig,
			callsAfterUnrelatedConfig,
			callsBeforeDebounce,
			callsAfterDiscoveryConfig,
			canceledByDiscoveryConfig,
			totalCalls: calls.length,
		}, {
			canceledByUnrelatedConfig: false,
			callsAfterUnrelatedConfig: 1,
			callsBeforeDebounce: 1,
			callsAfterDiscoveryConfig: 2,
			canceledByDiscoveryConfig: true,
			totalCalls: 3,
		});
	}));

	test('waits for plan before discovering and cancels in-flight discovery when plan clears', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { calls, plan, agentsEditor, setEditors, fireAgentInstructionsChanged, isBannerVisible } = setupBanner({ initialPlan: null });

		setEditors([agentsEditor]);
		fireAgentInstructionsChanged();
		await timeout(300);
		const callsWhileNoPlan = calls.length;

		plan.set(paidPlan, undefined);
		const callsAfterPlanArrives = calls.length;
		calls[0]?.deferred.complete([agentEntry]);
		await timeout(0);
		const visibleAfterPlanArrives = isBannerVisible();

		fireAgentInstructionsChanged();
		await timeout(250);
		plan.set(undefined, undefined);
		const canceledWhenPlanCleared = calls[1]?.token.isCancellationRequested;

		assert.deepStrictEqual({
			callsWhileNoPlan,
			callsAfterPlanArrives,
			visibleAfterPlanArrives,
			canceledWhenPlanCleared,
			visibleWhenPlanCleared: isBannerVisible(),
		}, {
			callsWhileNoPlan: 0,
			callsAfterPlanArrives: 1,
			visibleAfterPlanArrives: true,
			canceledWhenPlanCleared: true,
			visibleWhenPlanCleared: false,
		});
	}));
});
