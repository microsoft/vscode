/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import * as dom from '../../../../../../base/browser/dom.js';
import { ContextView, ContextViewDOMPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { IStringDictionary } from '../../../../../../base/common/collections.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../../../../base/common/keybindings.js';
import { OS } from '../../../../../../base/common/platform.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { AnchorPosition } from '../../../../../../base/common/layout.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../../base/common/errors.js';
import { MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { TabbedActionListWidget } from '../../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewDelegate, IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../../platform/opener/test/common/nullOpenerService.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { StateType } from '../../../../../../platform/update/common/update.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IResourceEditorInput } from '../../../../../../platform/editor/common/editor.js';
import { ILanguageModelPickerContext, LanguageModelPicker, LanguageModelPickerSelectionSource } from '../../../browser/languageModels/languageModelPicker.js';
import { IModelPickerOrganizationSupport } from '../../../browser/languageModels/modelPickerItemPrimitives.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelProviderDescriptor, ILanguageModelsService, IModelConfigurationAccess, IModelControlEntry, IModelsControlManifest } from '../../../common/languageModels.js';
import { withoutFusionEffortLevel, type IModelConfigPropertySchema } from '../../../browser/languageModels/modelPickerModelConfig.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { COPILOT_MODEL_DEFAULT_MODE_KEY, COPILOT_TOP_LEVEL_MODEL_KEY, IManagedSettingsService, ManagedSettingsData } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ModelPickerComparisonMode } from '../../../browser/widget/input/modelPicker/modelPickerComparisonMode.js';
import { getAgentModelPickerInput } from '../../../browser/widget/input/modelPicker/modelPickerAgentModels.js';
import { IAgentModelPreferences } from '../../../common/promptSyntax/languageProviders/promptModelResolver.js';
import { IModelPickerComparison, IModelPickerComparisonState, ModelComparisonAvailableContext, ModelComparisonPickerFocusedContext } from '../../../browser/widget/input/modelPicker/modelPickerComparison.js';
import { ILanguageModelPickerTab } from '../../../browser/languageModels/languageModelPickerTab.js';
import { LocalModelPickerTab } from '../../../browser/widget/input/modelPicker/modelPickerLocalModelTab.js';
import { createLocalModelPickerPresentation, IModelPickerLocalModels, isLocalModelDirectRow } from '../../../browser/widget/input/modelPicker/modelPickerLocalModelItems.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { ILocalModelFamilyV1, ILocalModelStatusV1 } from '../../../../../../platform/agentHost/common/localModel.js';
import { markOnboardingTarget } from '../../../../onboarding/browser/spotlight/onboardingTarget.js';
import { SpotlightPresentation } from '../../../../onboarding/browser/spotlight/spotlightPresentation.js';
import { ISpotlightPayload, SPOTLIGHT_PRESENTATION_KIND } from '../../../../onboarding/browser/spotlight/spotlightTypes.js';
import { IOnboardingScenario, OnboardingOutcome } from '../../../../onboarding/common/onboardingScenario.js';
import { TestHostService, TestLayoutService, TestQuickInputService } from '../../../../../test/browser/workbenchTestServices.js';
import '../../../browser/languageModels/media/modelPicker.css';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';

function model(id: string, configurable = true): ILanguageModelChatMetadataAndIdentifier {
	return {
		identifier: `copilot/${id}`,
		metadata: upcastPartial<ILanguageModelChatMetadata>({
			id, name: id, family: id, vendor: 'copilot', version: '1',
			maxContextWindowTokens: 200000,
			tooltip: 'Model information.',
			configurationSchema: configurable ? {
				properties: {
					effort: { type: 'string', group: 'navigation', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'low' },
					context: { type: 'number', group: 'tokens', enum: [32000, 64000], default: 32000 },
				}
			} : undefined,
		}),
	};
}

function harnessModel(harness: 'claude' | 'codex', id: string): ILanguageModelChatMetadataAndIdentifier {
	const result = model(id);
	return {
		...result,
		identifier: `agent-host-${harness}/${id}`,
		metadata: {
			...result.metadata,
			vendor: `agent-host-${harness}`,
			modelGroup: { id: harness },
			targetChatSessionType: `agent-host-${harness}`,
		},
	};
}

function createAutoModel(): ILanguageModelChatMetadataAndIdentifier {
	const auto = model('auto');
	return {
		...auto,
		metadata: {
			...auto.metadata,
			name: 'Auto',
			detail: '10% discount',
			autoModelDiscountPercent: 10,
			tooltip: ILanguageModelChatMetadata.getAutoModelDescription(),
			configurationSchema: {
				properties: {
					tier: {
						type: 'string', group: 'navigation', title: 'Optimize for',
						enum: ['efficiency', 'balance', 'intelligence'],
						enumItemLabels: ['Efficiency', 'Balance', 'Intelligence'],
						enumDescriptions: ['Cheaper models', 'Balances capability and cost', 'Most capable models'],
						default: 'balance',
					},
				}
			},
		},
	};
}

function createHydraFusionModel(): ILanguageModelChatMetadataAndIdentifier {
	const hydra = model('hydrafusion', false);
	return { ...hydra, metadata: { ...hydra.metadata, name: 'HydraFusion', modelGroup: { id: 'copilotcli' }, detail: 'Research preview', tooltip: 'HydraFusion routes the first eligible turn and may use multiple models.' } };
}

/** The name the agent host gives Auto when it presents it as Fusion. */
const copilotFusionName = 'Copilot Fusion';

/** Copilot Fusion as the agent host presents it: Auto with the provider's tiers, HydraFusion's among them. */
function createFusionModel(): ILanguageModelChatMetadataAndIdentifier {
	const auto = createAutoModel();
	return {
		...auto,
		metadata: {
			...auto.metadata,
			name: copilotFusionName,
			autoModelFusion: true,
			autoModelProviderTiers: true,
			configurationSchema: {
				properties: {
					tier: {
						type: 'string', group: 'navigation', title: 'Effort Level',
						enum: ['balance', 'hydrafusion', 'hydrafusion-max'],
						enumItemLabels: ['Standard', 'High', 'Max'],
						default: 'balance',
					},
				}
			},
		},
	};
}

function createHydraFusionMaxModel(): ILanguageModelChatMetadataAndIdentifier {
	const max = model('hydrafusion-max', false);
	return { ...max, metadata: { ...max.metadata, name: 'HydraFusion Max', modelGroup: { id: 'copilotcli' }, detail: 'Research preview', tooltip: 'HydraFusion Max routes the first eligible turn and may use multiple models.' } };
}

function localModelTab(localModels: IModelPickerLocalModels): ILanguageModelPickerTab {
	return new LocalModelPickerTab(localModels, NullOpenerService, new TestAccessibilityService());
}

suite('LanguageModelPicker', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const models = [model('First'), model('Second'), model('Fixed', false)];

	function createPicker(options: {
		agentModelPreferences?: IAgentModelPreferences;
		models?: ILanguageModelChatMetadataAndIdentifier[];
		access?: IModelConfigurationAccess;
		details?: string;
		cacheWarm?: boolean;
		contextViewLayer?: number;
		inDialog?: boolean;
		/** Vertical placement of the anchor, which otherwise sits at the bottom of the window like the chat input. */
		anchorTop?: string;
		realContextView?: boolean;
		policyDefault?: string;
		userDefault?: string;
		managedSettings?: ManagedSettingsData;
		selectedModelId?: string;
		pinnedModelIds?: string[];
		controlModels?: IStringDictionary<IModelControlEntry>;
		controlManifest?: IModelsControlManifest;
		entitlement?: ChatEntitlement;
		showUnavailable?: boolean;
		organizationSupport?: IModelPickerOrganizationSupport;
		manageSettingsUrl?: string;
		showManageModels?: boolean;
		manageModelsDisabledReason?: string;
		comparisonKeybinding?: number;
		providerPlaceholders?: ILanguageModelPickerContext['providerPlaceholders'];
		beforeSave?: (values: IStringDictionary<unknown>) => Promise<void>;
		comparison?: IModelPickerComparison;
		comparisonModels?: ILanguageModelChatMetadataAndIdentifier[];
		localModels?: IModelPickerLocalModels;
		onCreateModelRouter?: () => void;
		onEditModelRouter?: (file: URI) => void;
		canEditModelRouter?: (file: URI) => boolean;
	} = {}) {
		const container = dom.append(document.body, dom.$('.monaco-workbench.monaco-reduce-motion'));
		container.style.cssText = '--vscode-spacing-size60: 6px; --vscode-spacing-size160: 16px; --vscode-spacing-size200: 20px; --vscode-spacing-size280: 28px;';
		disposables.add(toDisposable(() => container.remove()));
		const anchorContainer = options.inDialog ? dom.append(container, dom.$('.monaco-dialog-box')) : container;
		const anchor = dom.append(anchorContainer, dom.$('button'));
		anchor.style.cssText = `position: fixed; ${options.anchorTop !== undefined ? `top: ${options.anchorTop}` : 'bottom: 20px'}; left: 20px; width: 120px; height: 22px;`;
		let popup = dom.append(container, dom.$('div'));
		const render = disposables.add(new MutableDisposable());
		let activeDelegate: IContextViewDelegate | undefined;
		let contextView = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				activeDelegate = delegate;
				render.value = delegate.render(popup) ?? undefined;
				return { close: () => contextView.hideContextView() };
			},
			hideContextView: () => {
				const delegate = activeDelegate;
				activeDelegate = undefined;
				delegate?.onHide?.();
				render.clear();
				dom.clearNode(popup);
			},
			getContextViewElement: () => popup,
			layout: () => { },
		});
		if (options.realContextView) {
			container.style.height = '100vh';
			const view = disposables.add(new ContextView(container, ContextViewDOMPosition.ABSOLUTE));
			popup = view.getViewElement();
			contextView = upcastPartial<IContextViewService>({
				showContextView: delegate => {
					activeDelegate = delegate;
					view.show(delegate);
					return { close: () => view.hide() };
				},
				hideContextView: () => view.hide(),
				getContextViewElement: () => popup,
				layout: () => view.layout(),
			});
		}
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = new class extends TestConfigurationService {
			managed = options.policyDefault !== undefined;

			override inspect<T>(key: string): IConfigurationValue<T> {
				const result = super.inspect<T>(key);
				return this.managed && key === ChatConfiguration.DefaultModel ? { ...result, policyValue: result.value } : result;
			}
		}({ [ChatConfiguration.DefaultModel]: options.policyDefault ?? options.userDefault });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.set(IConfigurationService, configurationService);
		instantiationService.set(IContextViewService, contextView);
		instantiationService.set(IHoverService, NullHoverService);
		instantiationService.set(IOpenerService, NullOpenerService);
		instantiationService.set(IProductService, upcastPartial<IProductService>({ version: '1.140.0' }));
		instantiationService.set(ILabelService, upcastPartial<ILabelService>({ getUriLabel: resource => resource.path }));
		const openedEditors: IResourceEditorInput[] = [];
		instantiationService.stub(IEditorService, {}, 'openEditor', async (input: IResourceEditorInput) => {
			openedEditors.push(input);
			return undefined;
		});
		const keybindingService = new MockKeybindingService();
		if (options.comparisonKeybinding) {
			const binding = decodeKeybinding(options.comparisonKeybinding, OS)!;
			sinon.stub(keybindingService, 'lookupKeybinding').returns(keybindingService.resolveKeybinding(binding)[0]);
		}
		instantiationService.set(IKeybindingService, keybindingService);
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		instantiationService.set(IContextKeyService, contextKeyService);
		instantiationService.set(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return true; }
		}());
		instantiationService.set(ILayoutService, upcastPartial<ILayoutService>({
			getContainer: () => container, mainContainer: container, onDidChangeActiveContainer: Event.None,
		}));
		instantiationService.set(IStorageService, disposables.add(new InMemoryStorageService()));
		let managedSettings = options.managedSettings ?? {};
		const managedSettingsChanged = disposables.add(new Emitter<void>());
		instantiationService.set(IManagedSettingsService, upcastPartial<IManagedSettingsService>({
			onDidChangeManagedSettings: managedSettingsChanged.event,
			getManagedSettings: () => managedSettings,
			getManagedSettingValue: key => managedSettings[key],
		}));
		let entitlement = options.entitlement ?? ChatEntitlement.Pro;
		const entitlementChanged = disposables.add(new Emitter<void>());
		instantiationService.set(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
			get entitlement() { return entitlement; },
			quotas: {},
			onDidChangeEntitlement: entitlementChanged.event,
		}));
		const userSettings = new Map<string, IStringDictionary<unknown>>();
		const languageModelsChanged = disposables.add(new Emitter<string>());
		const languageModelsService = upcastPartial<ILanguageModelsService>({
			onDidChangeLanguageModels: languageModelsChanged.event,
			getVendors: () => [
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'copilot', displayName: 'Copilot', isDefault: true }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'claude', displayName: 'Claude' }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'codex', displayName: 'Codex' }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'ollama', displayName: 'Ollama' }),
			],
			getLanguageModelGroups: () => [],
			getModelConfiguration: id => userSettings.get(id),
			setModelConfiguration: async (id, next) => {
				userSettings.set(id, { ...userSettings.get(id), ...next });
				languageModelsChanged.fire('copilot');
			},
			getModelConfigurationActions: () => [],
			getModelsControlManifest: () => options.controlManifest ?? { free: {}, paid: {} },
		});
		instantiationService.set(ILanguageModelsService, languageModelsService);
		const changed = disposables.add(new Emitter<readonly string[]>());
		const values = new Map<string, IStringDictionary<unknown>>();
		const access: IModelConfigurationAccess = options.access ?? {
			getModelConfiguration: id => values.get(id),
			getModelConfigurationActions: () => [],
			setModelConfiguration: async (id, next) => {
				if (options.beforeSave) {
					await options.beforeSave(next);
				}
				values.set(id, { ...values.get(id), ...next });
				changed.fire([id]);
			},
			onDidChange: changed.event,
		};
		const selections: string[] = [];
		const selectionSources: LanguageModelPickerSelectionSource[] = [];
		const pins: string[] = [];
		const unpins: string[] = [];
		const configurationChanges: Parameters<ILanguageModelPickerContext['onConfigurationChanged']>[] = [];
		let hintDismissed = false;
		const availableModels = options.models ?? models;
		const comparisonMode = options.comparison && instantiationService.createInstance(ModelPickerComparisonMode, options.comparison);
		const context: ILanguageModelPickerContext = {
			...getAgentModelPickerInput(options.agentModelPreferences, instantiationService),
			mode: comparisonMode,
			hostTab: options.localModels && localModelTab(options.localModels),
			isHostTabModel: isLocalModelDirectRow,
			models: availableModels, selectedModelId: options.selectedModelId ?? availableModels[0]?.identifier,
			modeModels: options.comparisonModels,
			pinnedModelIds: options.pinnedModelIds ?? [],
			controlModels: options.controlModels ?? Object.fromEntries(availableModels.map(model => [model.metadata.id, { exists: true, featured: true, label: model.metadata.name }])),
			configurationAccess: access, isUBB: false, showManageModels: options.showManageModels ?? false, manageModelsDisabledReason: options.manageModelsDisabledReason, providerPlaceholders: options.providerPlaceholders ?? [],
			unavailableContext: { show: !!options.showUnavailable, currentVSCodeVersion: '1.140.0', manageSettingsUrl: options.manageSettingsUrl, organizationSupport: options.organizationSupport, updateStateType: StateType.Idle },
			onUnavailableLinkClick: () => { },
			onSelect: (model, source) => {
				selections.push(model.identifier);
				selectionSources.push(source);
			},
			onTogglePin: (id, pinned) => (pinned ? pins : unpins).push(id),
			onManageModels: () => { },
			onCreateModelRouter: options.onCreateModelRouter,
			onEditModelRouter: options.onEditModelRouter,
			canEditModelRouter: options.canEditModelRouter,
			onDidToggleOtherModels: () => { },
			onDidSearch: () => { },
			onConfigurationChanged: (...change) => configurationChanges.push(change),
			detailsNotice: options.cacheWarm ? { text: 'Changing options resets the prompt cache.', dismiss: () => { hintDismissed = true; } } : undefined,
		};
		const picker = disposables.add(instantiationService.createInstance(LanguageModelPicker));
		picker.showChat(anchor, context, options.details, false, options.contextViewLayer);
		return {
			picker, popup, anchor, context, comparisonMode, languageModelsService, selections, selectionSources, pins, unpins, values, changed, configurationService, configurationChanges, contextKeyService, openedEditors,
			dismiss: () => contextView.hideContextView(),
			setEntitlement: (value: ChatEntitlement) => {
				entitlement = value;
				entitlementChanged.fire();
			},
			setManagedSettings: (value: ManagedSettingsData) => {
				managedSettings = value;
				managedSettingsChanged.fire();
			},
			get hintDismissed() { return hintDismissed; },
			get contextViewLayer() { return activeDelegate?.layer; },
			get anchorPosition() { return activeDelegate?.anchorPosition; },
		};
	}

	function element(container: ParentNode, selector: string): HTMLElement {
		const element = container.querySelector<HTMLElement>(selector);
		assert.ok(element, selector);
		return element;
	}

	function comparisonBounds(popup: HTMLElement) {
		const { x, y, width, height } = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
		const toggle = element(popup, '[data-id="comparison"]').getBoundingClientRect();
		return { x, y, width, height, toggleX: toggle.x, toggleY: toggle.y };
	}

	function openDetails(popup: HTMLElement, name: string): void {
		element(popup, `[role="button"][aria-label^="${name} Details"]`).click();
	}

	function goBack(popup: HTMLElement): void {
		element(popup, '[role="button"][aria-label^="Back to Models"]').click();
	}

	test('dialog-hosted details preserve the requested popup layer and below-anchor placement', () => {
		const result = createPicker({ inDialog: true, contextViewLayer: 1, details: models[0].identifier });
		const details = {
			layer: result.contextViewLayer,
			position: result.anchorPosition,
			model: result.popup.querySelector('.chat-model-card-name')?.textContent,
		};
		goBack(result.popup);
		assert.deepStrictEqual({
			details,
			list: { layer: result.contextViewLayer, position: result.anchorPosition },
			visible: result.picker.isVisible,
			selections: result.selections,
		}, {
			details: { layer: 1, position: AnchorPosition.BELOW, model: 'First' },
			list: { layer: 1, position: AnchorPosition.BELOW },
			visible: true,
			selections: [],
		});
	});

	for (const { placement, anchorTop, position } of [
		// Inline chat's input sits near the top of an editor, with little room above it.
		{ placement: 'near the top of the window', anchorTop: '40px', position: AnchorPosition.BELOW },
		{ placement: 'with too little room on either side', anchorTop: 'calc(50% - 11px)', position: AnchorPosition.ABOVE },
	]) {
		test(`the popup and its tabs fit beside an anchor ${placement} without covering it, on every tab`, () => {
			const local = model('Local');
			const result = createPicker({
				models: [...Array.from({ length: 40 }, (_, index) => model(`Model ${index}`)), {
					...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' },
				}],
				anchorTop,
				cacheWarm: true,
			});
			const anchorBounds = result.anchor.getBoundingClientRect();
			const placed = () => {
				const space = result.anchorPosition === AnchorPosition.ABOVE ? anchorBounds.top : result.anchor.ownerDocument.defaultView!.innerHeight - anchorBounds.bottom;
				const height = element(result.popup, '.chat-model-picker-widget').getBoundingClientRect().height;
				return { position: result.anchorPosition, fits: height <= space, height };
			};
			const initial = placed();
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			assert.deepStrictEqual({ initial, otherProvider: placed() }, {
				initial: { position, fits: true, height: initial.height },
				otherProvider: { position, fits: true, height: initial.height },
			});
		});
	}

	test('opens below at full height when only the tabs keep the popup from fitting above', () => {
		const natural = createPicker({ cacheWarm: true });
		const height = element(natural.popup, '.chat-model-picker-widget').getBoundingClientRect().height;
		const tabBarHeight = element(natural.popup, '.chat-model-picker-tabbar').getBoundingClientRect().height;
		natural.dismiss();
		// Above, there is room for the list and its banner but not for all of the tabs.
		const result = createPicker({ cacheWarm: true, anchorTop: `${height - tabBarHeight / 2}px` });
		assert.deepStrictEqual({
			position: result.anchorPosition,
			height: element(result.popup, '.chat-model-picker-widget').getBoundingClientRect().height,
		}, { position: AnchorPosition.BELOW, height });
	});

	function defaultBadgeModels(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-org-default-badge:not([hidden])'), badge => {
			const name = badge.closest('.monaco-list-row')?.querySelector('.title')?.textContent;
			assert.ok(name);
			return name;
		});
	}

	function selectedModels(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-model[aria-checked="true"] .title'), title => title.textContent!);
	}

	test('guided selection keeps the popup open, preserves configuration edits, excludes routing, and exposes accessible navigation', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			nextLabel: 'Configure Judge',
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		let finished = false;
		const comparison: IModelPickerComparison = {
			showPickerHint: constObservable(true),
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => state.set({ ...state.get()!, selectedModelIds: [id], canGoNext: state.get()!.hasNextStep !== false, canFinish: true, status: { text: '1 selected' } }, undefined),
			setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			back: () => {
				if (state.get()?.title === 'Synthesizer') {
					state.set({ ...state.get()!, title: 'Judge', backLabel: 'Configure Attempts', nextLabel: 'Configure Synthesis' }, undefined);
				} else {
					state.set(attempts, undefined);
				}
			},
			next: () => {
				const toSynthesizer = state.get()?.title === 'Judge';
				state.set({
					...attempts,
					title: toSynthesizer ? 'Synthesizer' : 'Judge',
					description: 'Optional review.',
					multiple: false,
					canGoBack: true,
					canFinish: true,
					hasNextStep: !toSynthesizer,
					backLabel: toSynthesizer ? 'Configure Judge' : 'Configure Attempts',
					nextLabel: toSynthesizer ? undefined : 'Configure Synthesis',
				}, undefined);
			},
			finish: () => finished = true,
		};
		const promotional = { ...models[0], metadata: { ...models[0].metadata, promo: { id: 'offer', discountPercent: 25, message: 'Temporary offer.' } } };
		const { popup, picker, selections, values, comparisonMode } = createPicker({ models: [createAutoModel(), createHydraFusionModel(), promotional, ...models.slice(1)], comparison, showManageModels: true });
		const hides: boolean[] = [];
		disposables.add(picker.onDidHide(() => hides.push(!!comparisonMode?.takeFinished())));
		const searchAction = element(popup, '[data-id="search"]');
		assert.deepStrictEqual({
			actions: [...popup.querySelectorAll<HTMLElement>('.tabbed-action-list-tabbar > .tabbed-action-list-tabbar-action')].map(action => action.dataset.id),
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			comparison: popup.querySelector('[data-id="comparison"]')?.getAttribute('aria-pressed'),
			footer: element(popup, '.tabbed-action-list-footer .monaco-button').getAttribute('aria-label'),
			search: {
				ariaLabel: searchAction.getAttribute('aria-label'),
				htmlTitle: searchAction.getAttribute('title'),
			},
		}, {
			actions: ['comparison', 'search'],
			addProvider: true,
			comparison: 'false',
			footer: 'Send Query to Multiple Models',
			search: {
				ariaLabel: 'Search Models',
				htmlTitle: 'Search Models',
			},
		});
		element(popup, '.tabbed-action-list-footer .monaco-button').click();
		const footerButtons = () => [...popup.querySelectorAll<HTMLElement>('.model-picker-comparison-actions .monaco-button')].filter(button => button.style.display !== 'none');
		/** Each footer button's label, with `(disabled)` when it is shown but cannot be used. */
		const buttons = () => footerButtons().map(button => `${button.getAttribute('aria-label') ?? button.textContent?.trim()}${button.classList.contains('disabled') ? ' (disabled)' : ''}`);
		const button = (label: string) => {
			const match = footerButtons().find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === label);
			assert.ok(match, label);
			return match;
		};
		const footerStatus = () => popup.querySelector('.model-picker-comparison-status')?.textContent;
		// Counted from the set size, since a short popup may scroll some choices out of view.
		const offered = (role: string) => Number(popup.querySelector(`[role="${role}"]`)?.getAttribute('aria-setsize') ?? 0);
		const firstRow = element(popup, '.chat-model-picker-model');
		assert.deepStrictEqual({
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			comparisonScope: element(popup, '.action-widget').classList.contains('model-picker-comparison'),
			routing: listRows(popup).some(label => label === 'Auto' || label === 'HydraFusion'),
			checks: offered('menuitemcheckbox'),
			checkboxes: popup.querySelectorAll('.chat-model-picker-checkbox').length,
			buttons: buttons(),
			status: footerStatus(),
			badge: firstRow.querySelector('.action-item-badge')?.textContent,
			configuration: firstRow.querySelector('.action-list-item-toolbar .action-label')?.textContent,
			details: firstRow.querySelector('.action-list-item-toolbar .action-label')?.getAttribute('aria-label'),
			accessible: firstRow.getAttribute('aria-label'),
			hover: firstRow.getAttribute('title'),
		}, {
			heading: 'Select models.', addProvider: false, comparisonScope: true, routing: false, checks: 3, checkboxes: 3, buttons: ['Done (disabled)', 'Configure Judge (disabled)'], status: '',
			badge: '25% off', configuration: 'Low · 32K', details: 'First Details, Low · 32K',
			accessible: 'First, 25% off, Effort Level: Low, Context: 32K',
			hover: 'First · Low · 32K',
		});
		button('Done').click();
		assert.deepStrictEqual({ finished, visible: picker.isVisible }, { finished: false, visible: true }, 'disabled Done does nothing');
		openDetails(popup, 'First');
		element(popup, '.chat-model-card [aria-label="Effort Level"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({
			step: state.get()?.title,
			comparisonModels: state.get()?.selectedModelIds,
			configuration: values.get(promotional.identifier),
			selections,
			visible: picker.isVisible,
		}, {
			step: 'Attempts', comparisonModels: [], configuration: { effort: 'high' }, selections: [], visible: true,
		});
		goBack(popup);
		const list = element(popup, '.monaco-list');
		list.focus();
		list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		assert.deepStrictEqual({
			visible: picker.isVisible, selected: selectedModels(popup).length, selections,
			checked: popup.querySelectorAll('.chat-model-picker-checked .chat-model-picker-checkbox.checked').length,
			count: popup.querySelector('select'),
			buttons: buttons(),
			status: footerStatus(),
		}, { visible: true, selected: 1, selections: [], checked: 1, count: null, buttons: ['Done', 'Configure Judge'], status: '1 selected' });
		button('Configure Judge').click();
		const [back, done] = footerButtons().map(button => button.getBoundingClientRect());
		assert.deepStrictEqual({
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			buttons: buttons(),
			buttonsFit: back.right <= done.left || back.bottom <= done.top,
			radios: offered('menuitemradio'),
			checkboxes: popup.querySelectorAll('[role="menuitemcheckbox"], .chat-model-picker-checkbox').length,
		}, { heading: 'Optional review.', addProvider: false, buttons: ['Configure Attempts', 'Done', 'Configure Synthesis (disabled)'], buttonsFit: true, radios: 3, checkboxes: 0 });
		element(popup, '.chat-model-picker-model').click();
		const judgeWithChoice = buttons();
		button('Configure Synthesis').click();
		assert.deepStrictEqual({
			judgeWithChoice,
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			radios: offered('menuitemradio'),
			buttons: buttons(),
		}, { judgeWithChoice: ['Configure Attempts', 'Done', 'Configure Synthesis'], heading: 'Optional review.', addProvider: false, radios: 3, buttons: ['Configure Judge', 'Done'] });
		button('Configure Judge').click();
		assert.strictEqual(popup.querySelector('.action-list-header-text')?.textContent, 'Optional review.');
		button('Configure Attempts').click();
		assert.strictEqual(popup.querySelector('.action-list-header-text')?.textContent, 'Select models.');
		element(popup, '[data-id="comparison"]').click();
		assert.strictEqual(element(popup, '[data-id="addProvider"]').getAttribute('aria-label'), 'Add Models...');
		element(popup, '[data-id="comparison"]').click();
		element(popup, '.chat-model-picker-model').click();
		button('Configure Judge').click();
		button('Done').click();
		assert.deepStrictEqual({ finished, visible: picker.isVisible, selections, hides }, { finished: true, visible: false, selections: [], hides: [true] });
	});

	test('model management retains its Add Models label and plus icon', () => {
		const { popup } = createPicker({ showManageModels: true });
		const action = element(popup, '[data-id="addProvider"]');
		assert.deepStrictEqual({
			label: action.getAttribute('aria-label'),
			addIcon: !!action.querySelector('.codicon-add'),
			comparisonFooter: !!popup.querySelector('.tabbed-action-list-footer'),
		}, { label: 'Add Models...', addIcon: true, comparisonFooter: false });
	});

	test('model management is disabled with its reason when models cannot be added', () => {
		const { popup, picker } = createPicker({ showManageModels: true, manageModelsDisabledReason: 'Not supported here' });
		const action = element(popup, '[data-id="addProvider"]');
		action.click();
		assert.deepStrictEqual({
			disabled: action.getAttribute('aria-disabled'),
			description: action.getAttribute('aria-description'),
			stillOpen: picker.isVisible,
		}, { disabled: 'true', description: 'Not supported here', stillOpen: true });
	});

	test('comparison footer shows the configured shortcut and the shortcut opens Attempts without selecting a model', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			showPickerHint: constObservable(true),
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models', startCommandId: 'test.compareModels',
			description: constObservable('Run one prompt in parallel and compare results.'),
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: () => { }, back: () => { }, next: () => { }, finish: () => { }, setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const shortcut = KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyM;
		const { picker, popup, selections } = createPicker({ comparison, comparisonKeybinding: shortcut });
		const shortcutLabel = new MockKeybindingService().resolveKeybinding(decodeKeybinding(shortcut, OS)!)[0].getLabel();
		const label = element(popup, '.tabbed-action-list-footer .monaco-button').textContent;
		const toggleLabel = element(popup, '[data-id="comparison"]').getAttribute('aria-label');
		picker.openWithFilter({ startMode: true });
		assert.deepStrictEqual({
			label,
			addIcon: popup.querySelector('.tabbed-action-list-footer .codicon-add') !== null,
			toggleLabel,
			step: state.get()?.title,
			selections,
			visible: picker.isVisible,
			footer: popup.querySelector('.model-picker-comparison-actions') !== null,
			toggle: popup.querySelector('[data-id="comparison"][aria-pressed="true"]') !== null,
		}, {
			label: `Send Query to Multiple Models (${shortcutLabel})`,
			addIcon: false,
			toggleLabel: `Compare Models (${shortcutLabel})\n\nRun one prompt in parallel and compare results.`,
			step: 'Attempts', selections: [], visible: true, footer: true, toggle: true,
		});
	});

	for (const showHint of [undefined, false, true]) {
		test(`comparison discovery footer is opt-in (${showHint}) and preserves the comparison toggle`, () => {
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state: constObservable(undefined), label: 'Compare Models',
				showPickerHint: showHint === undefined ? undefined : constObservable(showHint),
				start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { popup } = createPicker({ comparison });
			assert.deepStrictEqual({
				hint: !!popup.querySelector('.tabbed-action-list-footer'),
				toggle: !!popup.querySelector('[aria-label="Compare Models"] .codicon-compare'),
			}, { hint: showHint === true, toggle: true });
		});
	}

	test('comparison guidance attaches only outside setup and is disposed on close', () => {
		let renderedButton: HTMLElement | undefined;
		let rendered = 0;
		let disposed = 0;
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			renderToggle: button => {
				renderedButton = button;
				rendered++;
				return toDisposable(() => disposed++);
			},
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => { }, select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { picker, popup } = createPicker({ comparison, realContextView: true });
		const attached = renderedButton === element(popup, '[data-id="comparison"]');
		element(popup, '[data-id="comparison"]').click();
		const duringSetup = { rendered, disposed };
		picker.hide();
		assert.deepStrictEqual({ attached, duringSetup, afterClose: { rendered, disposed } }, {
			attached: true, duringSetup: { rendered: 1, disposed: 1 }, afterClose: { rendered: 1, disposed: 1 },
		});
	});

	for (const dismiss of ['understood', 'escape'] as const) {
		test(`comparison spotlight preserves the real picker through deferred blur and ${dismiss}`, async () => {
			const aborted = disposables.add(new Emitter<void>());
			let guidanceDisposed = 0;
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state: constObservable(undefined), label: 'Compare Models',
				renderToggle: button => {
					const target = markOnboardingTarget(button, 'test.compareModels');
					return toDisposable(() => {
						target.dispose();
						guidanceDisposed++;
						aborted.fire();
					});
				},
				start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { picker, popup, anchor, contextKeyService } = createPicker({ comparison, realContextView: true });
			const toggle = element(popup, '[data-id="comparison"]');
			toggle.focus();
			// Hidden Electron test windows do not emit native focus events.
			toggle.dispatchEvent(new FocusEvent('focus'));
			const previousFocus = document.activeElement;
			const layout = new class extends TestLayoutService {
				override getContainer() { return document.body; }
			}();
			const presentation = disposables.add(new SpotlightPresentation(layout, new TestHostService(), contextKeyService, new TestConfigurationService(), NullTelemetryService, new TestDialogService(), new TestQuickInputService()));
			const scenario: IOnboardingScenario<ISpotlightPayload> = {
				id: 'test.compareModels',
				trigger: { kind: 'auto' },
				presentation: {
					kind: SPOTLIGHT_PRESENTATION_KIND,
					payload: {
						steps: [{
							id: 'compareModels', targetId: 'test.compareModels',
							title: 'Try more than one approach', description: 'Compare models and optionally judge and synthesize their results.',
							nextButtonLabel: 'Understood', allowTargetInteraction: true, advanceOnTargetClick: true, hideNext: false,
						}],
					},
				},
			};
			const shown = new DeferredPromise<void>();
			const result = presentation.run(scenario, {
				targetWindow: dom.getWindow(anchor), onAbort: aborted.event, onDidShow: () => { void shown.complete(); },
			});
			await shown.p;
			const callout = element(document.body, '.spotlight-callout');
			const next = element(callout, '.monaco-button:not([style*="display: none"])');
			toggle.dispatchEvent(new FocusEvent('blur'));
			await timeout(0);
			const afterBlur = {
				pickerVisible: picker.isVisible, calloutVisible: callout.isConnected,
				focusInCallout: callout.contains(document.activeElement), guidanceDisposed,
			};
			if (dismiss === 'understood') {
				next.click();
			} else {
				next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
			}
			const outcome = (await result).outcome;
			await timeout(0);
			const afterDismiss = {
				pickerVisible: picker.isVisible, calloutVisible: callout.isConnected,
				focusRestored: document.activeElement === previousFocus, guidanceDisposed,
			};
			toggle.focus();
			toggle.dispatchEvent(new FocusEvent('focus'));
			anchor.focus();
			toggle.dispatchEvent(new FocusEvent('blur'));
			await timeout(0);
			assert.deepStrictEqual({ afterBlur, outcome, afterDismiss, closedOnBlur: !picker.isVisible, guidanceDisposed }, {
				afterBlur: { pickerVisible: true, calloutVisible: true, focusInCallout: true, guidanceDisposed: 0 },
				outcome: dismiss === 'understood' ? OnboardingOutcome.Completed : OnboardingOutcome.Skipped,
				afterDismiss: { pickerVisible: true, calloutVisible: false, focusRestored: true, guidanceDisposed: 0 },
				closedOnBlur: true, guidanceDisposed: 1,
			});
		});
	}

	test('comparison shortcut contexts follow picker focus without the discovery hint', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			showPickerHint: constObservable(false),
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: () => { }, back: () => { }, next: () => { }, finish: () => { }, setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const result = createPicker({ comparison });
		const shortcutContext = () => {
			const list = element(result.popup, '.monaco-list');
			list.focus();
			const context = result.contextKeyService.getContext(list);
			return {
				available: context.getValue(ModelComparisonAvailableContext.key),
				pickerFocused: context.getValue(ModelComparisonPickerFocusedContext.key),
			};
		};
		const hint = !!result.popup.querySelector('.tabbed-action-list-footer .monaco-button');
		const before = shortcutContext();
		result.picker.openWithFilter({ startMode: true });
		assert.deepStrictEqual({
			hint,
			before,
			during: shortcutContext(),
		}, {
			hint: false,
			before: { available: true, pickerFocused: true },
			during: { available: true, pickerFocused: true },
		});
	});

	for (const anchorTop of ['50.5px', '400.5px', undefined]) {
		test(`comparison keeps the popup and toggle in place and stays anchored after reopening (${anchorTop ?? 'bottom'})`, () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
			const summary = observableValue<string | undefined>('summary', undefined);
			const showPickerHint = observableValue('showPickerHint', anchorTop === undefined);
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary, state, showPickerHint, label: 'Compare Models',
				start: () => {
					showPickerHint.set(false, undefined);
					state.set({
						title: 'Attempts', description: 'Select two or more models to run one prompt in parallel and compare their responses side by side.',
						summary: '', selectedModelIds: [], multiple: true, maxSelections: 10,
						canGoBack: false, canGoNext: false, canFinish: true,
					}, undefined);
				},
				cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
				select: () => { }, setCount: () => { }, back: () => { }, next: () => { },
				finish: () => summary.set('2 Attempts', undefined),
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const allModels = [...models, ...Array.from({ length: 25 }, (_, index) => model(`Other-${index}`))];
			const { picker, popup, anchor, context } = createPicker({
				comparison, realContextView: true, anchorTop, showManageModels: true,
				models: allModels,
				pinnedModelIds: anchorTop === undefined ? allModels.map(model => model.identifier) : [],
				comparisonModels: anchorTop === '400.5px'
					? [...models, ...Array.from({ length: 50 }, (_, index) => model(`Other-${index}`))]
					: undefined,
				controlModels: { First: { label: 'First', exists: true, featured: true }, Second: { label: 'Second', exists: true, featured: true } },
			});
			anchor.style.left = 'calc(100% - 500px)';
			picker.showChat(anchor, context);
			const listHeight = () => element(popup, '.monaco-list').offsetHeight;
			popup.style.setProperty('--vscode-strokeThickness', '1px');
			popup.style.setProperty('--vscode-inputOption-activeBackground', 'rgb(10, 20, 30)');
			popup.style.setProperty('--vscode-inputOption-activeBorder', 'rgb(40, 50, 60)');
			const toggleState = () => {
				const toggle = element(popup, '[aria-label="Compare Models"]');
				const style = dom.getWindow(toggle).getComputedStyle(toggle);
				return {
					compare: !!toggle.querySelector('.codicon-compare'), pressed: toggle.getAttribute('aria-pressed'),
					background: style.backgroundColor, border: style.borderColor,
					width: toggle.offsetWidth, height: toggle.offsetHeight,
				};
			};
			const initialToggle = toggleState();
			const initial = comparisonBounds(popup);
			const initialRows = listHeight();
			const initialModels = listRows(popup);
			element(popup, '[aria-label="Compare Models"]').click();
			const activeToggle = toggleState();
			const comparing = comparisonBounds(popup);
			const firstRows = listHeight();
			element(popup, '[aria-label="Compare Models"]').click();
			assert.deepStrictEqual({
				comparing, restored: comparisonBounds(popup),
				rows: listRows(popup).slice(0, initialModels.length),
				initialToggle, activeToggle, inactiveToggle: toggleState(),
			}, {
				comparing: initial, restored: initial,
				rows: initialModels,
				initialToggle: { compare: true, pressed: 'false', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', width: 28, height: 28 },
				activeToggle: { compare: true, pressed: 'true', background: 'rgb(10, 20, 30)', border: 'rgb(40, 50, 60)', width: 28, height: 28 },
				inactiveToggle: { compare: true, pressed: 'false', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', width: 28, height: 28 },
			});
			element(popup, '[data-id="search"]').click();
			const searching = comparisonBounds(popup);
			element(popup, '[aria-label="Compare Models"]').click();
			const comparingSearch = comparisonBounds(popup);
			element(popup, '.model-picker-comparison-done').click();
			anchor.style.width = '38px';
			picker.showChat(anchor, context);
			const reopened = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
			// The view lines up with the anchor at the device pixels its edges are painted at, so compare painted edges
			const dpr = dom.getWindow(popup).devicePixelRatio;
			const painted = (value: number) => Math.round(value * dpr);
			const isBesideAnchor = (rect: DOMRect) => painted(rect.bottom) <= painted(anchor.getBoundingClientRect().top) || painted(rect.top) >= painted(anchor.getBoundingClientRect().bottom);
			const isAligned = (rect: DOMRect) => painted(rect.left) === painted(anchor.getBoundingClientRect().left);
			assert.deepStrictEqual({
				listFits: firstRows > 0 && firstRows < initialRows,
				withinViewportCap: firstRows <= Math.floor(dom.getWindow(popup).innerHeight * 0.6),
				searching, comparingSearch,
				reopened: comparisonBounds(popup),
				stableRows: listHeight() === firstRows,
				aligned: isAligned(reopened),
				besideAnchor: isBesideAnchor(reopened),
				fitsWindow: reopened.top >= 0 && reopened.bottom <= dom.getWindow(popup).innerHeight,
			}, { listFits: true, withinViewportCap: true, searching: initial, comparingSearch: initial, reopened: initial, stableRows: true, aligned: true, besideAnchor: true, fitsWindow: true });
		});
	}

	test('comparison stays vertically anchored when its list fills the fractional space above the trigger', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select two or more models to compare their responses side by side.',
				summary: '', selectedModelIds: [], multiple: true, maxSelections: 10,
				canGoBack: false, canGoNext: false, canFinish: true,
			}, undefined),
			cancel: () => { }, reset: () => { }, select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const manyModels = Array.from({ length: 25 }, (_, index) => model(`Model-${index}`));
		const { picker, popup, anchor, context, dismiss } = createPicker({
			comparison, realContextView: true, anchorTop: '400.5px', models: manyModels,
			pinnedModelIds: manyModels.map(model => model.identifier),
			controlModels: Object.fromEntries(manyModels.map(model => [model.metadata.id, { label: model.metadata.name, exists: true, featured: true }])),
		});
		dismiss();
		for (const size of [2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36]) {
			anchor.parentElement!.style.setProperty(`--vscode-spacing-size${size * 10}`, `${size}px`);
		}
		anchor.parentElement!.style.setProperty('--vscode-strokeThickness', '1px');
		anchor.parentElement!.style.setProperty('--vscode-fontSize-label1', '13px');
		anchor.style.left = 'calc(100% - 500px)';
		picker.showChat(anchor, context);
		const initial = comparisonBounds(popup);
		element(popup, '[aria-label="Compare Models"]').click();
		const bounds = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
		const trigger = anchor.getBoundingClientRect();
		assert.ok(bounds.height > 300, `Expected a constrained list, got ${bounds.height}`);
		// The view lines up with the trigger at the device pixels its edges are painted at
		const dpr = dom.getWindow(popup).devicePixelRatio;
		const painted = (value: number) => Math.round(value * dpr);
		assert.deepStrictEqual({
			comparing: comparisonBounds(popup),
			aligned: painted(bounds.left) === painted(trigger.left),
			above: painted(bounds.bottom) <= painted(trigger.top),
			fits: bounds.top >= 0,
		}, { comparing: initial, aligned: true, above: true, fits: true });
	});

	test('comparison shows every harness tab and selects attempts, judge, and synthesizer across them', () => {
		const copilot = models[0];
		const claude = harnessModel('claude', 'Claude Choice');
		const codex = harnessModel('codex', 'Codex Choice');
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		type ComparisonStepTitle = 'Attempts' | 'Judge' | 'Synthesizer';
		let step: ComparisonStepTitle = 'Attempts';
		const selections: Partial<Record<ComparisonStepTitle, string[]>> = {};
		const update = () => state.set({
			title: step,
			description: `Select ${step.toLowerCase()}.`,
			summary: 'Comparison',
			selectedModelIds: selections[step] ?? [],
			multiple: step === 'Attempts',
			maxSelections: step === 'Attempts' ? 10 : 1,
			canGoBack: step !== 'Attempts',
			canGoNext: step !== 'Synthesizer' && (selections[step]?.length ?? 0) > 0,
			canFinish: true,
			hasNextStep: step !== 'Synthesizer',
		}, undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: update,
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = selections[step] ?? [];
				selections[step] = step === 'Attempts'
					? current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id]
					: current[0] === id ? [] : [id];
				update();
			},
			setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			back: () => {
				step = step === 'Synthesizer' ? 'Judge' : 'Attempts';
				update();
			},
			next: () => {
				step = step === 'Attempts' ? 'Judge' : 'Synthesizer';
				update();
			},
			finish: () => { },
		};
		const { popup } = createPicker({
			models,
			comparisonModels: [...models, claude, codex],
			comparison,
		});
		const tabs = () => Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label'));
		const select = (tab: string, modelLabel: string) => {
			const tabElement = element(popup, `.chat-model-picker-tabbar [aria-label="${tab}"]`);
			if (tabElement.getAttribute('aria-checked') !== 'true') {
				tabElement.click();
			}
			const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(candidate => candidate.querySelector('.title')?.textContent === modelLabel);
			assert.ok(row, modelLabel);
			row.click();
		};
		const before = tabs();
		element(popup, '[aria-label="Compare Models"]').click();
		const comparing = tabs();
		select('Claude', 'Claude Choice');
		select('Copilot', 'First');
		element(popup, '.model-picker-comparison-next').click();
		select('Codex', 'Codex Choice');
		element(popup, '.model-picker-comparison-next').click();
		select('Claude', 'Claude Choice');
		assert.deepStrictEqual({ before, comparing, selections }, {
			before: ['Copilot'],
			comparing: ['Copilot', 'Claude', 'Codex'],
			selections: {
				Attempts: [claude.identifier, copilot.identifier],
				Judge: [codex.identifier],
				Synthesizer: [claude.identifier],
			},
		});
	});

	test('checking a compare-mode model updates the rows in place instead of showing the list again', async () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, status: { text: `${ids.length} selected` } }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup } = createPicker({ comparison, models: [harnessModel('claude', 'First')] });
		const initial = comparisonBounds(popup);
		element(popup, '[aria-label="Compare Models"]').click();
		// Showing the picker again would replace the list, revealing the checked row at the top.
		const list = element(popup, '.monaco-list');
		element(popup, '.chat-model-picker-model').click();
		await timeout(0);
		assert.deepStrictEqual({
			bounds: comparisonBounds(popup),
			hasVisibleRow: list.offsetHeight >= element(popup, '.chat-model-picker-model').offsetHeight,
			sameList: popup.querySelector('.monaco-list') === list,
			checked: [...popup.querySelectorAll('.chat-model-picker-checked .title')].map(title => title.textContent),
			focused: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
			status: popup.querySelector('.model-picker-comparison-status')?.textContent,
		}, { bounds: initial, hasVisibleRow: true, sameList: true, checked: ['First'], focused: 'First', status: '1 selected' });
	});

	test('a compare-mode row reuses the model Details flyout for reasoning effort without disturbing checkbox selection or the single-model path', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const selectedIds: string[] = [];
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				selectedIds.push(id);
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, canFinish: ids.length >= 2 }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			finish: () => { },
		};
		const result = createPicker({ models: [createAutoModel(), createHydraFusionModel(), ...models], comparison });
		element(result.popup, '[aria-label="Compare Models"]').click();
		// Check the first row ("First").
		element(result.popup, '.chat-model-picker-model').click();
		assert.deepStrictEqual(selectedModels(result.popup), ['First']);
		// Open Details for a different, unchecked row and change its reasoning effort.
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({
			savedEffort: result.values.get(models[1].identifier),
			// The single-model select path must never fire while a comparison is active.
			singleModelSelections: result.selections,
		}, {
			savedEffort: { effort: 'high' },
			singleModelSelections: [],
		});
		goBack(result.popup);
		assert.deepStrictEqual({
			// "First" is still the only checked row; visiting "Second"'s Details did not check it.
			checked: selectedModels(result.popup),
			// comparison.select was called only for the checkbox click, not for the Details save.
			comparisonSelections: selectedIds,
		}, {
			checked: ['First'],
			comparisonSelections: ['copilot/First'],
		});
	});

	test('comparison offers Fusion and its tiers without standalone HydraFusion or single-model selection', async () => {
		const fusion = createFusionModel();
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
			select: id => state.set({ ...state.get()!, selectedModelIds: [id] }, undefined),
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup, selections, values } = createPicker({
			models: [fusion, createHydraFusionModel(), createHydraFusionMaxModel(), ...models],
			selectedModelId: 'copilot/hydrafusion',
			comparison,
		});
		element(popup, '[aria-label="Compare Models"]').click();
		const rows = listRows(popup);
		element(popup, '.chat-model-picker-model').click();
		openDetails(popup, copilotFusionName);
		const tiers = [...popup.querySelectorAll<HTMLElement>('.chat-model-card [role="radio"]')].map(tier => tier.textContent);
		element(popup, '.chat-model-card [role="radio"]:last-child').click();
		await timeout(0);
		goBack(popup);

		assert.deepStrictEqual({
			fusionVisible: rows.includes(copilotFusionName),
			standaloneHydraFusion: rows.some(label => label === 'HydraFusion' || label === 'HydraFusion Max'),
			tiers,
			configuration: values.get(fusion.identifier),
			checked: selectedModels(popup),
			selections,
		}, {
			fusionVisible: true,
			standaloneHydraFusion: false,
			tiers: ['Standard', 'High', 'Max'],
			configuration: { tier: 'hydrafusion-max' },
			checked: [copilotFusionName],
			selections: [],
		});
	});

	test('compare-mode Details use the destination model schema instead of an unsupported active-harness tier', () => {
		const codexModel = harnessModel('codex', 'GPT-6.1 Sol');
		const destinationModel: ILanguageModelChatMetadataAndIdentifier = {
			...codexModel,
			metadata: {
				...codexModel.metadata,
				configurationSchema: {
					properties: {
						thinkingLevel: {
							type: 'string', group: 'navigation', title: 'Effort Level',
							enum: ['medium', 'high'], enumItemLabels: ['Medium', 'High'], default: 'medium',
						},
						contextSize: { type: 'number', group: 'tokens', enum: [272000, 922000], default: 272000 },
					},
				},
			},
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
			select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const access: IModelConfigurationAccess = {
			getModelConfiguration: () => ({ tier: 'priority', thinkingLevel: 'medium', contextSize: 272000 }),
			getModelConfigurationSchema: () => ({
				properties: {
					tier: {
						type: 'string', group: 'navigation', title: 'Service Tier',
						enum: ['standard', 'priority'], enumItemLabels: ['Standard', 'Priority'], default: 'standard',
					},
					thinkingLevel: {
						type: 'string', group: 'navigation', title: 'Effort Level',
						enum: ['medium', 'high'], enumItemLabels: ['Medium', 'High'], default: 'medium',
					},
					contextSize: { type: 'number', group: 'tokens', enum: [272000, 922000], default: 272000 },
				},
			}),
			getModelConfigurationActions: () => [],
			setModelConfiguration: async () => { },
		};
		const { popup } = createPicker({ models: [destinationModel], comparison, access });

		element(popup, '[aria-label="Compare Models"]').click();
		openDetails(popup, 'GPT-6.1 Sol');
		const controls = Array.from(popup.querySelectorAll('.chat-model-card [role="radio"]'), control => ({
			label: control.textContent?.trim(),
			checked: control.getAttribute('aria-checked'),
		}));

		assert.deepStrictEqual(controls, [
			{ label: 'Medium', checked: 'true' },
			{ label: 'High', checked: 'false' },
			{ label: '272K', checked: 'true' },
			{ label: '1M', checked: 'false' },
		]);
	});

	test('Details still select their model while comparing is available but not started', async () => {
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), label: 'Compare Models',
			state: observableValue<IModelPickerComparisonState | undefined>('comparison', undefined),
			start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			reconcileVariants: () => assert.fail('Ordinary Details must not reconcile an inactive comparison draft'),
		};
		const result = createPicker({ comparison });
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({ selections: result.selections, values: result.values.get(models[1].identifier) }, {
			selections: [models[1].identifier], values: { effort: 'high' },
		});
	});

	test('changing a compared model\'s effort refreshes its row without measuring the popup again', async () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
			select: id => state.set({ ...state.get()!, selectedModelIds: [id], status: { text: '1 selected' } }, undefined),
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup, picker } = createPicker({ comparison });
		element(popup, '[aria-label="Compare Models"]').click();
		element(popup, '.chat-model-picker-model').click();
		await timeout(0);
		openDetails(popup, 'First');
		// Measuring the list again once Details closes resizes the popup, which can push it beside its anchor.
		const refreshes = sinon.spy(TabbedActionListWidget.prototype, 'refreshActiveList');
		try {
			element(popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
			await timeout(0);
			// Saving a model's configuration can also update the model list.
			picker.refresh(models);
		} finally {
			refreshes.restore();
		}
		goBack(popup);
		assert.deepStrictEqual({
			refreshed: refreshes.called,
			measuredAgain: refreshes.args.some(([options]) => !options?.preserveSize),
			summary: popup.querySelector('.chat-model-picker-checked .action-list-item-toolbar .action-label')?.textContent,
		}, { refreshed: true, measuredAgain: false, summary: 'High · 32K' });
	});

	test('a checked compare-mode row reconciles effort variants and renders a keyboard-native remove control', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const variantsByModel = new Map<string, { configuration: Record<string, string | number | boolean | null>; label: string }[]>();
		const baseConfigurations = new Map<string, Readonly<Record<string, string | number | boolean | null>>>();
		const configurationsEqual = (
			left: Readonly<Record<string, string | number | boolean | null>>,
			right: Readonly<Record<string, string | number | boolean | null>>,
		) => Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => left[key] === right[key]);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, canFinish: ids.length >= 2, status: { text: `${ids.length} selected` } }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { },
			finish: () => { },
			getVariants: modelId => variantsByModel.get(modelId) ?? [],
			addVariant: (modelId, configuration, label, baseConfiguration) => {
				if (baseConfiguration) {
					baseConfigurations.set(modelId, baseConfiguration);
				}
				const existing = variantsByModel.get(modelId) ?? [];
				if (!existing.some(variant => configurationsEqual(variant.configuration, configuration)) && (!baseConfiguration || !configurationsEqual(baseConfiguration, configuration))) {
					variantsByModel.set(modelId, [...existing, { configuration, label }]);
				}
			},
			removeVariant: (modelId, index) => {
				variantsByModel.set(modelId, (variantsByModel.get(modelId) ?? []).filter((_, candidate) => candidate !== index));
			},
			reconcileVariants: (modelId, baseConfiguration) => {
				baseConfigurations.set(modelId, baseConfiguration);
				variantsByModel.set(modelId, (variantsByModel.get(modelId) ?? []).filter(variant => !configurationsEqual(variant.configuration, baseConfiguration)));
			},
		};
		const result = createPicker({ comparison });
		const addableLabels = () => Array.from(result.popup.querySelectorAll('.chat-model-card-comparison-variant-chip.addable'), chip => chip.textContent?.trim());
		const addedLabels = () => Array.from(result.popup.querySelectorAll('.chat-model-card-comparison-variant-chip.added'), chip => chip.textContent?.trim());
		const rowBadge = () => element(result.popup, '.chat-model-picker-model').querySelector('.action-label')?.textContent;

		element(result.popup, '[aria-label="Compare Models"]').click();
		// Check "First" (default effort is Low, from its schema default).
		element(result.popup, '.chat-model-picker-model').click();
		openDetails(result.popup, 'First');
		const beforeAdd = { addable: addableLabels(), added: addedLabels() };

		element(result.popup, '.chat-model-card-comparison-variant-chip.addable').click();
		const afterAdd = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		const firstRemove = element(result.popup, '.chat-model-card-comparison-variant-remove') as HTMLButtonElement;
		const removeControl = { tagName: firstRemove.tagName, type: firstRemove.type };
		goBack(result.popup);
		const badgeAfterAdd = rowBadge();

		openDetails(result.popup, 'First');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		const afterBaseChange = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		element(result.popup, '.chat-model-card-comparison-variant-chip.addable').click();
		(element(result.popup, '.chat-model-card-comparison-variant-remove') as HTMLButtonElement).click();
		const afterRemove = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		goBack(result.popup);

		assert.deepStrictEqual({ beforeAdd, afterAdd, removeControl, badgeAfterAdd, afterBaseChange, afterRemove, badgeAfterRemove: rowBadge() }, {
			beforeAdd: { addable: ['High'], added: [] },
			afterAdd: { addable: [], added: ['High'], stored: [{ configuration: { effort: 'high' }, label: 'High' }] },
			removeControl: { tagName: 'BUTTON', type: 'button' },
			badgeAfterAdd: 'Low · 32K +1',
			afterBaseChange: { addable: ['Low'], added: [], stored: [] },
			afterRemove: { addable: ['Low'], added: [], stored: [] },
			badgeAfterRemove: 'High · 32K',
		});
	});
	for (const committed of [false, true]) {
		for (const dismissal of ['Escape', 'click-away'] as const) {
			test(`${dismissal} cancels working selections without changing ${committed ? 'committed comparison' : 'single-model'} state`, () => {
				const state = observableValue<IModelPickerComparisonState | undefined>('draft', undefined);
				const summary = constObservable(committed ? '2 Attempts' : undefined);
				let cancelled = 0;
				const comparison: IModelPickerComparison = {
					available: constObservable(true), summary, state, label: 'Compare Models',
					start: () => state.set({
						title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: committed ? [models[0].identifier] : [],
						multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
					}, undefined),
					cancel: () => { cancelled++; state.set(undefined, undefined); },
					reset: () => assert.fail('Dismissal must not reset committed state'),
					select: id => state.set({ ...state.get()!, selectedModelIds: [id] }, undefined),
					back: () => { }, next: () => { }, setCount: () => { },
					getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
					finish: () => assert.fail('Dismissal must not commit'),
				};
				const { picker, popup, anchor, context, dismiss, selections } = createPicker({ comparison });
				if (!committed) {
					element(popup, '[aria-label="Compare Models"]').click();
				}
				element(popup, '.chat-model-picker-model').click();
				if (dismissal === 'Escape') {
					element(popup, '.monaco-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
				} else {
					dismiss();
				}
				const closed = { visible: picker.isVisible, state: state.get(), cancelled, selections, summary: comparison.summary.get() };
				picker.showChat(anchor, context);
				assert.deepStrictEqual({
					closed, reopened: state.get()?.selectedModelIds,
				}, {
					closed: { visible: false, state: undefined, cancelled: 1, selections: [], summary: committed ? '2 Attempts' : undefined },
					reopened: committed ? [models[0].identifier] : undefined,
				});
			});
		}
	}

	/** The active list's rows, with separators prefixed by `--` and followed by their heading. */
	function listRows(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row'), row => row.classList.contains('separator')
			? `--${row.textContent ?? ''}`
			: row.querySelector('.title')?.textContent ?? '');
	}

	for (const clickSelection of [false, true]) {
		test(`comparison selections preserve typed search text and focused model with ${clickSelection ? 'mouse' : 'keyboard'} selection`, async () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
				start: () => state.set({
					title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: [],
					multiple: true, maxSelections: 10, canGoBack: false, canGoNext: true, canFinish: false,
				}, undefined),
				cancel: () => state.set(undefined, undefined),
				reset: () => state.set(undefined, undefined),
				select: id => {
					const draft = state.get()!;
					state.set({ ...draft, selectedModelIds: draft.selectedModelIds.includes(id) ? draft.selectedModelIds.filter(selected => selected !== id) : [...draft.selectedModelIds, id] }, undefined);
				},
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const result = createPicker({ comparison });
			const { picker, popup } = result;
			element(popup, '[aria-label="Compare Models"]').click();
			element(popup, '[data-id="search"]').click();
			const filterInput = popup.querySelector<HTMLInputElement>('input')!;
			filterInput.value = 'Fi';
			filterInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
			const snapshots = [];
			for (const key of [undefined, 'ArrowDown', 'ArrowUp']) {
				const input = popup.querySelector<HTMLInputElement>('input')!;
				if (key) {
					input.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'ArrowDown' ? 40 : 38, bubbles: true }));
				}
				if (clickSelection && !key) {
					const row = element(popup, '.monaco-list-row.focused');
					row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
					row.click();
				} else {
					input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
				}
				await timeout(0);
				snapshots.push({
					filter: popup.querySelector<HTMLInputElement>('input')?.value,
					inputFocused: dom.isActiveElement(input),
					focused: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
					selected: state.get()?.selectedModelIds,
				});
			}
			assert.deepStrictEqual(snapshots, [
				{ filter: 'Fi', inputFocused: true, focused: 'First', selected: [models[0].identifier] },
				{ filter: 'Fi', inputFocused: true, focused: 'Fixed', selected: [models[0].identifier, models[2].identifier] },
				{ filter: 'Fi', inputFocused: true, focused: 'First', selected: [models[2].identifier] },
			]);
			const activeElement = dom.getActiveElement()!;
			const typing = new KeyboardEvent('keydown', { key: 'x', keyCode: 88, bubbles: true, cancelable: true });
			if (activeElement.dispatchEvent(typing) && activeElement instanceof HTMLInputElement) {
				activeElement.value += 'x';
				activeElement.dispatchEvent(new InputEvent('input', { bubbles: true }));
			}
			assert.strictEqual(filterInput.value, 'Fix');
			picker.hide();
			reopen(result);
			element(popup, '[aria-label="Compare Models"]').click();
			element(popup, '[data-id="search"]').click();
			assert.strictEqual(popup.querySelector<HTMLInputElement>('input')?.value, '');
		});
	}

	for (const query of ['', 'Choice']) {
		test(`comparison selections preserve the search viewport (query: "${query}")`, async () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', {
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			});
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
				start: () => { }, cancel: () => state.set(undefined, undefined), reset: () => { },
				select: id => {
					const selectedModelIds = state.get()!.selectedModelIds.includes(id) ? [] : [id];
					state.set({ ...state.get()!, selectedModelIds, canFinish: selectedModelIds.length > 0 }, undefined);
				},
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { picker, popup } = createPicker({
				comparison, realContextView: true, anchorTop: '400px',
				models: Array.from({ length: 30 }, (_, index) => model(`Choice ${String(index).padStart(2, '0')}`)),
			});
			element(popup, '[data-id="search"]').click();
			const input = popup.querySelector<HTMLInputElement>('input')!;
			input.value = query;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			for (let index = 0; index < 25; index++) {
				input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
			}
			await timeout(0);
			const viewport = () => {
				const { x, y, width, height } = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
				return { x, y, width, height, scroll: element(popup, '.monaco-list-rows').style.top };
			};
			const before = viewport();
			assert.ok(Number.parseFloat(before.scroll) < 0, 'the results are scrolled before selecting a model');
			const row = popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')[1];
			const selectedLabel = row.querySelector('.title')!.textContent;
			for (const checked of [true, false]) {
				const currentRow = [...popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')].find(candidate => candidate.querySelector('.title')?.textContent === selectedLabel)!;
				currentRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
				currentRow.click();
				await timeout(0);
				assert.deepStrictEqual({
					viewport: viewport(),
					query: popup.querySelector<HTMLInputElement>('input')?.value,
					sameInput: popup.querySelector('input') === input,
					inputFocused: dom.isActiveElement(input),
					checked: popup.querySelector('.chat-model-picker-checked .title')?.textContent,
					doneEnabled: !element(popup, '.model-picker-comparison-done').classList.contains('disabled'),
					visible: picker.isVisible,
				}, { viewport: before, query, sameInput: true, inputFocused: true, checked: checked ? selectedLabel : undefined, doneEnabled: checked, visible: true });
			}
		});
	}

	test('search lists newer model versions first without reversing alphabetical order', () => {
		const models = [
			['gpt-5.6-sol', 'GPT-5.6 Sol'],
			['gpt-6-sol', 'GPT-6 Sol'],
			['gpt-6.1-sol', 'GPT-6.1 Sol'],
			['claude-sonnet-5', 'Claude Sonnet 5'],
		].map(([id, name]) => {
			const entry = model(id);
			return { ...entry, metadata: { ...entry.metadata, name } };
		});
		const { popup } = createPicker({ models, selectedModelId: models[2].identifier, pinnedModelIds: models.map(model => model.identifier) });
		element(popup, '[data-id="search"]').click();
		const input = popup.querySelector<HTMLInputElement>('input')!;
		const results = ['', 'sol'].map(query => {
			input.value = query;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			return [...popup.querySelectorAll('.chat-model-picker-model .title')].map(title => title.textContent);
		});
		assert.deepStrictEqual(results, [
			['Claude Sonnet 5', 'GPT-6.1 Sol', 'GPT-6 Sol', 'GPT-5.6 Sol'],
			['GPT-6.1 Sol', 'GPT-6 Sol', 'GPT-5.6 Sol'],
		]);
	});

	test('idempotent filtered opening focuses the exact row without selecting it', () => {
		const a = model('same');
		const b = { ...model('same'), identifier: 'codex/target', metadata: { ...a.metadata, vendor: 'codex', modelPickerGroup: { id: 'copilot', label: 'GitHub Copilot' } } };
		const { picker, popup, selections } = createPicker({ models: [a, b] });
		picker.openWithFilter({ initialFilterValue: 'same', initialFocusItemId: b.identifier });
		picker.openWithFilter({ initialFilterValue: 'same', initialFocusItemId: b.identifier });
		const input = popup.querySelector<HTMLInputElement>('input');
		assert.deepStrictEqual({ visible: picker.isVisible, query: input?.value, selections }, { visible: true, query: 'same', selections: [] });
		assert.ok(popup.querySelector('.monaco-list-row.focused'));
	});

	for (const required of [false, true]) {
		test(`agent ${required ? 'required' : 'preferred'} badges preserve exact-ID precedence over aliases`, () => {
			const sonnet = model('sonnet');
			const exact = { ...sonnet, identifier: 'sonnet', metadata: { ...sonnet.metadata, name: 'Exact Sonnet' } };
			const alias = model('alias');
			const { popup } = createPicker({
				models: [exact, { ...alias, metadata: { ...alias.metadata, name: 'sonnet' } }],
				agentModelPreferences: { models: ['sonnet'], required },
			});
			const rows = Array.from(popup.querySelectorAll('.monaco-list-row'));
			assert.deepStrictEqual({
				visible: rows.filter(row => row.textContent?.includes('Agent ')).map(row => row.querySelector('.title')?.textContent),
				accessible: rows.filter(row => row.getAttribute('aria-label')?.includes(required ? 'Agent Required' : 'Agent Preferred')).map(row => row.getAttribute('aria-label')?.includes('Exact Sonnet')),
			}, { visible: ['Exact Sonnet'], accessible: [true] });
		});

		test(`announces authored models as agent ${required ? 'required' : 'preferred'} after an override`, () => {
			const { popup } = createPicker({
				agentModelPreferences: { models: ['First'], required },
				selectedModelId: models[1].identifier,
			});
			const rows = Array.from(popup.querySelectorAll('.monaco-list-row'));
			assert.deepStrictEqual(rows.filter(row => row.textContent?.includes('Agent ')).map(row => ({
				preferred: row.textContent?.includes('First'),
				label: row.getAttribute('aria-label')?.includes(required ? 'Agent Required' : 'Agent Preferred'),
			})), [{ preferred: true, label: true }]);
		});
	}

	for (const activation of ['click', 'Enter', 'Space'] as const) {
		test(`required models link opens the agent definition with ${activation}`, () => {
			const uri = URI.file('/agents/review.agent.md');
			const { popup, picker, openedEditors, selections } = createPicker({
				agentModelPreferences: { models: ['First'], required: true, source: { name: 'Review', uri } },
				cacheWarm: true,
			});
			const link = element(popup, '.chat-model-picker-agent-notice a');
			const label = link.textContent;
			const cacheHint = popup.textContent?.includes('Changing options resets the prompt cache.');
			if (activation === 'click') {
				link.click();
			} else {
				link.dispatchEvent(new KeyboardEvent('keydown', { key: activation === 'Enter' ? 'Enter' : ' ', keyCode: activation === 'Enter' ? 13 : 32, bubbles: true }));
			}
			assert.deepStrictEqual({ label, cacheHint, visible: picker.isVisible, opened: openedEditors, selections }, {
				label: 'Models defined by Review', cacheHint: true, visible: false, opened: [{ resource: uri, options: { override: 'default' } }], selections: [],
			});
		});
	}

	test('a model router\'s Details show its routes, pin it and open its file', () => {
		const resource = URI.file('/routers/daily.model-router.yaml');
		const router: ILanguageModelChatMetadataAndIdentifier = {
			identifier: 'copilot/model-router:daily',
			metadata: {
				...model('Daily Driver', false).metadata, id: 'model-router:daily', detail: 'Model router', tooltip: 'First to build, Second for quick questions.',
				detailsResource: resource, modelRouterRoutes: [{ name: 'build', model: 'First', effort: 'high' }, { model: 'Second' }],
			},
		};
		const { popup, picker, openedEditors, pins } = createPicker({ models: [...models, router], selectedModelId: router.identifier });
		openDetails(popup, 'Daily Driver');
		const details = {
			routes: Array.from(popup.querySelectorAll('.chat-model-card-route'), route => route.textContent),
			file: element(popup, '.chat-model-card-definition-file a').textContent,
			// Details used to open the file itself.
			opened: openedEditors.length,
			visible: picker.isVisible,
		};
		element(popup, '[aria-label="Pin Model"]').click();
		element(popup, '.chat-model-card-definition-file a').click();
		assert.deepStrictEqual({ details, pins, opened: openedEditors, visible: picker.isVisible }, {
			details: { routes: ['build (fallback)FirstHigh', 'Second'], file: 'daily.model-router.yaml', opened: 0, visible: true },
			pins: ['copilot/model-router:daily'],
			opened: [{ resource }],
			visible: false,
		});
	});

	test('a model router\'s Details open the router where routers are changed, when the chat offers that, and its file when it is not changed there', () => {
		const resource = URI.file('/routers/daily.model-router.yaml');
		// A router that is not changed there, as one a remote agent host reads from its own folders.
		const elsewhere = URI.file('/elsewhere/review.model-router.yaml');
		const routerOf = (name: string, id: string, file: URI): ILanguageModelChatMetadataAndIdentifier => ({
			identifier: `copilot/model-router:${id}`,
			metadata: { ...model(name, false).metadata, id: `model-router:${id}`, detailsResource: file, modelRouterRoutes: [{ model: 'First' }] },
		});
		const router = routerOf('Daily Driver', 'daily', resource);
		const edited: string[] = [];
		const open = (name: string) => {
			const { popup, picker, openedEditors } = createPicker({
				models: [...models, router, routerOf('Review', 'review', elsewhere)], selectedModelId: router.identifier,
				onEditModelRouter: file => edited.push(file.toString()), canEditModelRouter: file => file.path === resource.path,
			});
			openDetails(popup, name);
			const link = element(popup, '.chat-model-card-definition-file a');
			link.click();
			return { link: link.textContent, opened: openedEditors, visible: picker.isVisible };
		};
		assert.deepStrictEqual({ changedThere: open('Daily Driver'), elsewhere: open('Review'), edited }, {
			changedThere: { link: 'Edit Router', opened: [], visible: false },
			elsewhere: { link: 'review.model-router.yaml', opened: [{ resource: elsewhere }], visible: false },
			edited: [resource.toString()],
		});
	});

	test('required models without a source still explain the restriction', () => {
		const { popup } = createPicker({ agentModelPreferences: { models: ['First'], required: true } });
		const notice = element(popup, '.chat-model-picker-agent-notice');
		assert.deepStrictEqual({ text: notice.textContent, link: !!notice.querySelector('a') }, {
			text: 'Models defined by the current agent', link: false,
		});
	});

	for (const required of [false, true]) {
		test(`agent ${required ? 'required' : 'preferred'} models ${required ? 'are all listed' : 'keep the shortlist'} when the picker opens`, () => {
			const older = model('example-5.5');
			const newer = model('example-5.6');
			const { popup } = createPicker({
				models: [older, newer],
				selectedModelId: newer.identifier,
				agentModelPreferences: { models: [older.metadata.id, newer.metadata.id], required },
			});
			assert.deepStrictEqual(listRows(popup), required ? ['example-5.6', 'example-5.5'] : ['example-5.6', 'Other Models']);
		});
	}

	test('preferred models do not show a required-model explanation', () => {
		const { popup } = createPicker({ agentModelPreferences: { models: ['First'], required: false } });
		assert.strictEqual(popup.querySelector('.chat-model-picker-agent-notice'), null);
	});

	for (const initiallyAuto of [false, true]) {
		test(`provider changes retain the popup size when opened with ${initiallyAuto ? 'Auto' : 'a manual model'} selected`, () => {
			const older = model('example-5.5');
			const auto = createAutoModel();
			const local = model('Local');
			const { popup } = createPicker({
				models: [older, model('example-5.6'), auto, createHydraFusionModel(), {
					...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' },
				}],
				selectedModelId: initiallyAuto ? auto.identifier : older.identifier,
			});
			const bounds = () => {
				const { width, height, x, y } = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
				return { width, height, x, y };
			};
			const initial = bounds();
			const firstRow = listRows(popup)[0];
			element(popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			const otherProvider = bounds();
			element(popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
			assert.deepStrictEqual({ measurable: initial.height > 0, firstRow, otherProvider, restored: bounds() }, {
				measurable: true, firstRow: 'Auto', otherProvider: initial, restored: initial,
			});
		});
	}

	test('rebuilds provider tabs when the open picker gains or loses a provider', () => {
		const ollamaModel = model('Local');
		const ollama = { ...ollamaModel, identifier: 'ollama/local', metadata: { ...ollamaModel.metadata, vendor: 'ollama' } };
		const result = createPicker({ models: [models[0]], selectedModelId: models[0].identifier });
		const hasOllamaTab = () => !!result.popup.querySelector('.chat-model-picker-tabbar [aria-label="Ollama"]');
		const hasCopilotTab = () => !!result.popup.querySelector('.chat-model-picker-tabbar [aria-label="Copilot"]');
		result.picker.refresh([models[0], ollama]);
		const added = hasOllamaTab();
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
		const providerRows = listRows(result.popup);
		result.picker.refresh([models[0]]);
		assert.deepStrictEqual({ added, providerRows, removed: !hasOllamaTab(), retained: hasCopilotTab() }, {
			added: true,
			providerRows: ['Local'],
			removed: true,
			retained: true,
		});
	});

	test('remembers whether Other Models was expanded when the picker reopens', async () => {
		const older = model('example-5.5');
		const newer = model('example-5.6');
		const result = createPicker({ models: [older, newer], selectedModelId: newer.identifier });
		const toggleOtherModels = async () => {
			element(result.popup, '.chat-model-picker-section-toggle').click();
			await timeout(0);
		};
		const initial = listRows(result.popup);
		await toggleOtherModels();
		result.picker.hide();
		reopen(result);
		const reopenedExpanded = listRows(result.popup);
		await toggleOtherModels();
		result.picker.hide();
		reopen(result);
		assert.deepStrictEqual({ initial, reopenedExpanded, reopenedCollapsed: listRows(result.popup), selections: result.selections }, {
			initial: ['example-5.6', 'Other Models'],
			reopenedExpanded: ['example-5.6', 'Other Models', 'example-5.5'],
			reopenedCollapsed: ['example-5.6', 'Other Models'],
			selections: [],
		});
	});

	for (const target of ['list', 'search', 'details', 'detailsControl', 'back'] as const) {
		test(`Escape from ${target} closes the picker in one step`, () => {
			const { picker, popup, selections } = createPicker({ models: [...models, createAutoModel()] });
			let hidden = 0;
			disposables.add(picker.onDidHide(() => hidden++));
			if (target === 'search') {
				element(popup, '[data-id="search"]').click();
			} else if (target === 'details' || target === 'detailsControl' || target === 'back') {
				openDetails(popup, 'First');
			}
			const selectors = {
				list: '.monaco-list',
				search: 'input',
				details: '.tabbed-action-list-details',
				detailsControl: '.tabbed-action-list-details [role="radio"]',
				back: '[aria-label^="Back to Models"]',
			};
			const control = element(popup, selectors[target]);
			control.focus();
			control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
			assert.deepStrictEqual({ visible: picker.isVisible, remainingContent: popup.childElementCount, hidden, selections }, {
				visible: false, remainingContent: 0, hidden: 1, selections: [],
			});
		});
	}

	for (const scenario of [
		{ name: 'no configured default', expected: [] },
		{ name: 'a personal default', userDefault: 'First', expected: [] },
		{ name: 'a blank policy', policyDefault: '  ', expected: [] },
		{ name: 'the selected managed default', policyDefault: '  First  ', expected: ['First'] },
		{ name: 'a per-chat override', policyDefault: 'Second', expected: ['Second'] },
		{ name: 'an unavailable managed default', policyDefault: 'Unavailable', expected: [] },
		{ name: 'Auto as the managed default', models: [createAutoModel(), ...models], policyDefault: 'auto', expected: ['Auto'], selected: ['Auto'] },
		{ name: 'Auto overriding the managed default', models: [createAutoModel(), ...models], policyDefault: 'First', expected: ['First'], selected: ['Auto'] },
		...[
			{ name: 'a host-only managed default', policyDefault: undefined, managedModel: true, expected: ['Second'] },
			{ name: 'a host default overriding local policy', policyDefault: 'First', managedModel: true, expected: ['Second'] },
			{ name: 'local policy when only host configuration is managed', policyDefault: 'First', managedModel: false, expected: ['First'] },
		].map(scenario => ({
			...scenario,
			selected: ['First'],
			models: models.map(candidate => candidate.metadata.name === 'Second'
				? { ...candidate, metadata: { ...candidate.metadata, managedModelDefaults: { model: scenario.managedModel, keys: ['reasoningEffort'] } } }
				: candidate),
		})),
		...[false, true].map(pinned => ({
			name: `an older managed default ${pinned ? 'pinned' : 'in the shortlist'}`,
			models: [model('example-5.5'), model('example-5.6')],
			policyDefault: 'example-5.5', selectedModelId: 'copilot/example-5.6',
			pinnedModelIds: pinned ? ['copilot/example-5.5'] : [],
			expected: ['example-5.5'], selected: ['example-5.6'],
		})),
	]) {
		test(`badges ${scenario.name} without changing the selection`, () => {
			const { popup, selections } = createPicker(scenario);
			assert.deepStrictEqual({
				defaults: defaultBadgeModels(popup),
				selected: selectedModels(popup),
				selections,
			}, { defaults: scenario.expected, selected: scenario.selected ?? ['First'], selections: [] });
		});
	}

	test('keeps the pill on the default when selection changes and refreshes open Details when policy changes', async () => {
		const { picker, popup, configurationService, selections } = createPicker({ policyDefault: 'First' });
		picker.setSelectedModel('copilot/Second');
		const overridden = defaultBadgeModels(popup);
		await configurationService.setUserConfiguration(ChatConfiguration.DefaultModel, 'Second');
		const change = upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: section => section === ChatConfiguration.DefaultModel });
		configurationService.onDidChangeConfigurationEmitter.fire(change);
		const changedPolicy = defaultBadgeModels(popup);
		openDetails(popup, 'Second');
		const explanation = popup.querySelector('.chat-model-card-org-default')?.textContent;
		configurationService.managed = false;
		configurationService.onDidChangeConfigurationEmitter.fire(change);
		const unmanagedDetails = popup.querySelector('.chat-model-card-org-default');
		const focusedControl = document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label');
		goBack(popup);
		assert.deepStrictEqual({ overridden, changedPolicy, explanation, unmanagedDetails, focusedControl, unmanaged: defaultBadgeModels(popup), selections }, {
			overridden: ['First'], changedPolicy: ['Second'],
			explanation: 'Your organization sets Second as the default for new chats. You can choose another model for this chat.',
			unmanagedDetails: null, focusedControl: 'Effort Level', unmanaged: [], selections: [],
		});
	});

	test('explains the organization default by mode and refreshes open Details when managed settings change', () => {
		const organization = { [COPILOT_TOP_LEVEL_MODEL_KEY]: 'Second' };
		const { popup, setManagedSettings, selections } = createPicker({ managedSettings: { ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'soft' } });
		const badged = defaultBadgeModels(popup);
		openDetails(popup, 'Second');
		const explanation = () => popup.querySelector('.chat-model-card-org-default')?.textContent ?? null;
		const soft = explanation();
		setManagedSettings({ ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'last-used' });
		const lastUsed = explanation();
		setManagedSettings({});
		const unmanaged = explanation();
		goBack(popup);
		assert.deepStrictEqual({ badged, soft, lastUsed, unmanaged, unmanagedBadges: defaultBadgeModels(popup), selections }, {
			badged: ['Second'],
			soft: 'Your organization sets Second as the default for new chats. If you set your own default model, new chats start on it instead.',
			lastUsed: 'Your organization sets Second as the default for new chats. New chats start on your own default model or the model you last chose, if you have one.',
			unmanaged: null, unmanagedBadges: [], selections: [],
		});
	});

	test('refreshes the policy badge and the Auto row when models arrive or leave', () => {
		const { picker, popup, selections } = createPicker({ policyDefault: 'Late' });
		const state = () => ({ defaults: defaultBadgeModels(popup), auto: listRows(popup).includes('Auto') });
		const initial = state();
		picker.refresh([...models, model('Late'), createAutoModel()]);
		const added = state();
		picker.refresh(models);
		assert.deepStrictEqual({ initial, added, removed: state(), selections }, {
			initial: { defaults: [], auto: false },
			added: { defaults: ['Late'], auto: true },
			removed: { defaults: [], auto: false }, selections: [],
		});
	});

	for (const badge of ['25% off', 'Retiring', 'Copilot']) {
		test(`keeps ${badge} beside the organization-default pill`, () => {
			const first = model('First');
			const { popup } = createPicker({
				policyDefault: 'First',
				models: [{
					...first,
					metadata: {
						...first.metadata,
						promo: badge !== 'Copilot' ? { id: 'promo', discountPercent: 25, message: 'Discounted for a limited time.' } : undefined,
						warningText: badge === 'Retiring' ? { model_pending_deprecation: 'This model is retiring soon.' } : undefined,
					},
				}],
			});
			if (badge === 'Copilot') {
				element(popup, '[data-id="search"]').click();
			}
			const row = element(popup, '.chat-model-picker-org-default-badge').closest('.monaco-list-row')!;
			assert.deepStrictEqual({
				badges: Array.from(row.querySelectorAll('.action-item-badge'), badge => badge.textContent),
				configurationReadout: row.querySelector('.action-list-item-toolbar .action-label')?.textContent,
				accessible: row.getAttribute('aria-label')?.includes(`${badge}, Org default`),
				hover: row.getAttribute('title')?.includes('Your organization sets First as the default for new chats.'),
				configurationHover: row.getAttribute('title')?.includes('Low'),
			}, {
				badges: [badge, 'Org default'],
				configurationReadout: 'Low · 32K',
				accessible: true,
				hover: true,
				configurationHover: true,
			});
		});
	}

	test('badges a collapsed speed pair and names the actual organization-default variant in Details', () => {
		const { picker, popup, selections } = createPicker({
			policyDefault: 'example-2.5-fast',
			models: [models[0], model('example-2.5'), model('example-2.5-fast')],
		});
		const standard = defaultBadgeModels(popup);
		openDetails(popup, 'example-2.5');
		const explanation = popup.querySelector('.chat-model-card-org-default')?.textContent;
		goBack(popup);
		picker.setSelectedModel('copilot/example-2.5-fast');
		assert.deepStrictEqual({ standard, explanation, fast: defaultBadgeModels(popup), selections }, {
			standard: ['example-2.5'],
			explanation: 'Your organization sets example-2.5-fast as the default for new chats. You can choose another model for this chat.',
			fast: ['example-2.5-fast'],
			selections: [],
		});
	});

	/** The labels of the options in the open details' tier control: Auto's "Optimize for", or Fusion's "Effort Level". */
	function autoTiers(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.tabbed-action-list-details :is([role="radiogroup"][aria-label="Optimize for"], [role="radiogroup"][aria-label="Effort Level"]) [role="radio"]'), option => option.textContent ?? '');
	}

	function chooseOption(popup: HTMLElement, label: string): void {
		const option = Array.from(popup.querySelectorAll<HTMLElement>('.tabbed-action-list-details [role="radio"]')).find(option => option.textContent === label);
		assert.ok(option, label);
		option.click();
	}

	function selectRow(popup: HTMLElement, label: string): void {
		const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === label);
		assert.ok(row, label);
		row.click();
	}

	test('HydraFusion without an Auto to join is a plain entry of its own, without a description or flyout', () => {
		const auto = model('auto', false);
		const hydra = createHydraFusionModel();
		const result = createPicker({ models: [auto, hydra, ...models], selectedModelId: auto.identifier });
		const row = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-model'))
			.find(row => row.querySelector('.title')?.textContent === 'HydraFusion');
		assert.ok(row);
		const snapshot = {
			leading: listRows(result.popup).slice(0, 2),
			detail: row.querySelector('.detail')?.textContent ?? '',
			ariaLabel: row.getAttribute('aria-label'),
			chevron: !!row.querySelector('.action-list-submenu-indicator.has-submenu'),
		};
		row.click();
		assert.deepStrictEqual({ ...snapshot, selections: result.selections }, {
			leading: ['auto', 'HydraFusion'],
			detail: '',
			ariaLabel: 'HydraFusion, Research preview',
			chevron: false,
			selections: [hydra.identifier],
		});
	});

	test('outside Fusion, HydraFusion is a model of its own beside Auto, with Default and Max as its tiers', async () => {
		const auto = createAutoModel();
		const hydra = createHydraFusionModel();
		const max = createHydraFusionMaxModel();
		const result = createPicker({ models: [...models, auto, hydra, max], selectedModelId: models[0].identifier });
		const hydraFusionRow = () => {
			const row = Array.from(result.popup.querySelectorAll('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === 'HydraFusion')!;
			return { checked: row.getAttribute('aria-checked'), readout: row.querySelector('.action-label')?.textContent };
		};
		const card = () => ({
			dialog: result.popup.querySelector('.tabbed-action-list-details')?.getAttribute('aria-label'),
			name: result.popup.querySelector('.tabbed-action-list-details .chat-model-card-name')?.textContent,
			description: result.popup.querySelector('.tabbed-action-list-details .chat-model-card > .chat-model-card-description')?.textContent,
			headings: Array.from(result.popup.querySelectorAll('.tabbed-action-list-details .chat-model-card-section-title'), heading => heading.textContent),
			options: Array.from(result.popup.querySelectorAll('.tabbed-action-list-details [role="radiogroup"][aria-label="Copilot Fusion effort level"] [role="radio"]'), option => option.textContent),
			active: result.popup.querySelector('.tabbed-action-list-details [role="radio"][aria-checked="true"]')?.textContent,
		});
		const list = { rows: listRows(result.popup), hydraFusion: hydraFusionRow() };
		openDetails(result.popup, 'Auto');
		const autoOptions = autoTiers(result.popup);
		goBack(result.popup);
		openDetails(result.popup, 'HydraFusion');
		const opened = card();
		chooseOption(result.popup, 'Max');
		await timeout(0);
		const chosen = card();
		goBack(result.popup);
		const listWithMax = hydraFusionRow();
		// HydraFusion's row keeps standing for Max while another model is in use.
		selectRow(result.popup, 'First');
		reopen(result);
		const remembered = hydraFusionRow();
		assert.deepStrictEqual({ list, autoOptions, opened, chosen, listWithMax, remembered, selections: result.selections }, {
			list: { rows: ['Auto', 'HydraFusion', '--', 'First', 'Fixed', 'Second'], hydraFusion: { checked: 'false', readout: 'Default' } },
			autoOptions: ['Efficiency', 'Balance', 'Intelligence'],
			opened: { dialog: 'HydraFusion Details', name: 'HydraFusion', description: 'HydraFusion routes the first eligible turn and may use multiple models. Learn more', headings: [], options: ['Default', 'Max'], active: 'Default' },
			chosen: { dialog: 'HydraFusion Details', name: 'HydraFusion', description: 'HydraFusion routes the first eligible turn and may use multiple models. Learn more', headings: [], options: ['Default', 'Max'], active: 'Max' },
			listWithMax: { checked: 'true', readout: 'Max' },
			remembered: { checked: 'false', readout: 'Max' },
			selections: [max.identifier, models[0].identifier],
		});
	});

	test('HydraFusion\'s row keeps standing for a tier the chat started on after another model is chosen', () => {
		const max = createHydraFusionMaxModel();
		const result = createPicker({ models: [...models, createAutoModel(), createHydraFusionModel(), max], selectedModelId: max.identifier });
		const readout = () => Array.from(result.popup.querySelectorAll('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === 'HydraFusion')?.querySelector('.action-label')?.textContent;
		const initial = readout();
		selectRow(result.popup, 'First');
		reopen(result);
		assert.deepStrictEqual({ initial, afterSwitching: readout(), selections: result.selections }, {
			initial: 'Max',
			afterSwitching: 'Max',
			selections: [models[0].identifier],
		});
	});

	test('HydraFusion\'s row carries an organization default of either tier, standing for it until another tier is chosen', () => {
		const result = createPicker({ policyDefault: 'hydrafusion-max', models: [...models, createAutoModel(), createHydraFusionModel(), createHydraFusionMaxModel()], selectedModelId: models[0].identifier });
		const readout = Array.from(result.popup.querySelectorAll('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === 'HydraFusion')?.querySelector('.action-label')?.textContent;
		const defaults = defaultBadgeModels(result.popup);
		openDetails(result.popup, 'HydraFusion');
		const details = result.popup.querySelector('.tabbed-action-list-details .chat-model-card-org-default')?.textContent;
		assert.deepStrictEqual({ readout, defaults, details }, {
			readout: 'Max',
			defaults: ['HydraFusion'],
			details: 'Your organization sets HydraFusion Max as the default for new chats. You can choose another model for this chat.',
		});
	});

	/** Reopens the picker on the latest selection, as the chat input does. */
	function reopen(result: ReturnType<typeof createPicker>): void {
		result.picker.showChat(result.anchor, { ...result.context, selectedModelId: result.selections.at(-1) ?? result.context.selectedModelId });
	}

	test('HydraFusion has no tiers of its own without HydraFusion Max from Copilot, and is never one of Auto\'s', () => {
		const otherBase = createHydraFusionMaxModel();
		const other = { ...otherBase, identifier: 'claude/hydrafusion-max', metadata: { ...otherBase.metadata, name: 'Other Max', modelGroup: { id: 'claude' } } };
		const result = createPicker({ models: [...models, createAutoModel(), createHydraFusionModel(), other], selectedModelId: models[0].identifier });
		const hydraFusionDetails = !!result.popup.querySelector('[role="button"][aria-label^="HydraFusion Details"]');
		openDetails(result.popup, 'Auto');
		assert.deepStrictEqual({ hydraFusionDetails, autoOptions: autoTiers(result.popup) }, { hydraFusionDetails: false, autoOptions: ['Efficiency', 'Balance', 'Intelligence'] });
	});

	test('Fusion with the provider\'s tiers offers Standard, High, and Max once, routing all three through Fusion, with a badge for the tier shown', async () => {
		const fusion = createFusionModel();
		const day = 24 * 60 * 60 * 1000;
		const providerFusion: ILanguageModelChatMetadataAndIdentifier = {
			...fusion,
			metadata: {
				...fusion.metadata,
				autoModelProviderTiers: true,
				// As the agent host presents it: while the service promotes Fusion's tiers, Fusion has no discount of its own.
				autoModelDiscountPercent: undefined,
				autoModelTierPromotions: [{ id: 'launch', message: 'Get 30% off Fusion Max.', discountPercent: 30, tierIds: ['hydrafusion-max'], startsAt: new Date(Date.now() - day).toISOString() }],
				configurationSchema: {
					properties: {
						tier: { type: 'string', group: 'navigation', title: 'Effort Level', enum: ['balance', 'hydrafusion', 'hydrafusion-max'], enumItemLabels: ['Standard', 'High', 'Max'], enumDescriptions: ['Standard from the service.', 'High from the service.', 'Max from the service.'], default: 'balance' },
					},
				},
			},
		};
		const result = createPicker({ models: [...models, providerFusion, createHydraFusionModel(), createHydraFusionMaxModel()], selectedModelId: models[0].identifier });
		const rowBadge = () => Array.from(result.popup.querySelectorAll('.chat-model-picker-model'))
			.find(row => row.querySelector('.title')?.textContent === copilotFusionName)?.querySelector('.action-item-badge')?.textContent;
		const cardBadge = () => result.popup.querySelector('.chat-model-card-badge:not([hidden])')?.textContent;
		const badges = { row: rowBadge(), card: '' };
		openDetails(result.popup, copilotFusionName);
		badges.card = cardBadge() ?? '';
		const tiers = autoTiers(result.popup);
		chooseOption(result.popup, 'Max');
		const cardOnClick = cardBadge();
		await timeout(0);
		const description = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-card-tier-description, .chat-model-card-discount-description')).find(element => !element.hidden)?.textContent;
		const promotion = result.popup.querySelector('.chat-model-card-tier-promotion')?.textContent;
		goBack(result.popup);
		assert.deepStrictEqual({ badges, cardOnClick, rowAfter: rowBadge(), tiers, description, promotion, selections: result.selections, tier: result.values.get(providerFusion.identifier)?.tier }, {
			badges: { row: 'Recommended', card: '' },
			cardOnClick: '30% discount',
			rowAfter: '30% discount',
			tiers: ['Standard', 'High', 'Max'],
			description: 'Max from the service.',
			promotion: 'Get 30% off Fusion Max.',
			selections: ['copilot/auto'],
			tier: 'hydrafusion-max',
		});
	});

	test('Copilot Fusion leads on a row twice the height of the others, with a line saying what it does, its discount, or else Recommended, badge in Fusion\'s style', () => {
		const rowOf = (popup: HTMLElement, label: string) => Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === label)!;
		const describe = (row: HTMLElement) => ({
			height: dom.getWindow(row).getComputedStyle(row).height,
			featured: row.classList.contains('chat-model-picker-featured'),
			detail: row.querySelector('.detail')?.textContent,
			badge: row.querySelector('.action-item-badge')?.textContent,
			badgeStyle: ['fusion', 'preview'].find(style => row.classList.contains(`chat-model-picker-badge-${style}`)),
		});
		const fusion = createPicker({ models: [...models, createFusionModel()], selectedModelId: models[0].identifier });
		const fusionRows = { fusion: describe(rowOf(fusion.popup, copilotFusionName)), other: describe(rowOf(fusion.popup, 'First')) };
		const fullPriceFusion = createFusionModel();
		const fullPrice = createPicker({ models: [...models, { ...fullPriceFusion, metadata: { ...fullPriceFusion.metadata, autoModelDiscountPercent: undefined } }], selectedModelId: models[0].identifier });
		const fullPriceRow = rowOf(fullPrice.popup, copilotFusionName);
		const auto = createPicker({ models: [...models, createAutoModel()], selectedModelId: models[0].identifier });
		assert.deepStrictEqual({ ...fusionRows, fullPrice: describe(fullPriceRow), fullPriceAriaLabel: fullPriceRow.getAttribute('aria-label'), auto: describe(rowOf(auto.popup, 'Auto')) }, {
			fusion: { height: '48px', featured: true, detail: 'Picks or combines the best models for your task', badge: '10% discount', badgeStyle: 'fusion' },
			other: { height: '24px', featured: false, detail: '', badge: '', badgeStyle: undefined },
			fullPrice: { height: '48px', featured: true, detail: 'Picks or combines the best models for your task', badge: 'Recommended', badgeStyle: 'fusion' },
			fullPriceAriaLabel: 'Copilot Fusion, Recommended, Picks or combines the best models for your task, Effort Level: Standard',
			auto: { height: '24px', featured: false, detail: '', badge: '10% discount', badgeStyle: 'preview' },
		});
	});

	test('Copilot Fusion as the organization default says so on the line beneath its name, keeping its first line for its discount and effort level', () => {
		const { popup } = createPicker({ models: [...models, createFusionModel()], policyDefault: 'auto', selectedModelId: models[0].identifier });
		const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(candidate => candidate.querySelector('.title')?.textContent === copilotFusionName)!;
		const title = element(row, '.title').getBoundingClientRect();
		const discount = element(row, ':scope > .action-item-badge').getBoundingClientRect();
		const orgDefault = element(row, '.chat-model-picker-org-default-badge').getBoundingClientRect();
		const detail = element(row, '.detail').getBoundingClientRect();
		const readout = element(row, '.action-list-item-toolbar .action-label');
		assert.deepStrictEqual({
			badges: Array.from(row.querySelectorAll('.action-item-badge'), badge => badge.textContent),
			detail: row.querySelector('.detail')?.textContent,
			orgDefaultBeneathName: orgDefault.top >= title.bottom,
			orgDefaultBeforeDetail: orgDefault.right < detail.left && orgDefault.top < detail.bottom && detail.top < orgDefault.bottom,
			matchingBadgeGaps: discount.left - title.right === detail.left - orgDefault.right,
			readout: readout.textContent,
			readoutFits: readout.scrollWidth <= readout.clientWidth,
			hover: row.title,
		}, {
			badges: ['10% discount', 'Org default'],
			detail: 'Picks or combines the best models for your task',
			orgDefaultBeneathName: true,
			orgDefaultBeforeDetail: true,
			matchingBadgeGaps: true,
			readout: 'Standard',
			readoutFits: true,
			hover: 'Copilot Fusion selects a single model or orchestrates multiple models to complete your task.\nYour organization sets Copilot Fusion as the default for new chats. You can choose another model for this chat.',
		});
	});

	test('the Copilot Fusion row describes Fusion in its tooltip', () => {
		const rowTitle = (popup: HTMLElement, label: string) => Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === label)?.title;
		const fusion = createPicker({ models: [...models, createFusionModel()], selectedModelId: models[0].identifier });
		const auto = createPicker({ models: [...models, createAutoModel()], selectedModelId: models[0].identifier });
		assert.deepStrictEqual({ fusion: rowTitle(fusion.popup, copilotFusionName), auto: rowTitle(auto.popup, 'Auto') }, {
			fusion: 'Copilot Fusion selects a single model or orchestrates multiple models to complete your task.',
			auto: 'Auto \u00b7 Balance',
		});
	});

	test('Fusion does not offer HydraFusion Max beside provider tiers that hide it', () => {
		const fusion = createFusionModel();
		const providerFusion: ILanguageModelChatMetadataAndIdentifier = {
			...fusion,
			metadata: {
				...fusion.metadata,
				autoModelProviderTiers: true,
				configurationSchema: {
					properties: {
						tier: { type: 'string', group: 'navigation', title: 'Effort Level', enum: ['balance', 'hydrafusion'], enumItemLabels: ['Standard', 'High'], default: 'balance' },
					},
				},
			},
		};
		const result = createPicker({ models: [...models, providerFusion, createHydraFusionModel(), createHydraFusionMaxModel()], selectedModelId: models[0].identifier });
		openDetails(result.popup, copilotFusionName);
		assert.deepStrictEqual(autoTiers(result.popup), ['Standard', 'High']);
	});

	test('in inline chat, Fusion shows no effort level and no details, and offers no HydraFusion, whether or not its host pins a tier there', () => {
		const open = (inlineChatTier: string | undefined) => {
			const base = createFusionModel();
			const fusion = { ...base, metadata: { ...base.metadata, autoModelFusionInlineChatTier: inlineChatTier } };
			const available = [...models, fusion, createHydraFusionModel(), createHydraFusionMaxModel()];
			const values = new Map<string, IStringDictionary<unknown>>([[fusion.identifier, { tier: 'hydrafusion' }]]);
			const access = withoutFusionEffortLevel({
				getModelConfiguration: id => values.get(id),
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (id, next) => { values.set(id, { ...values.get(id), ...next }); },
			}, id => available.find(model => model.identifier === id)?.metadata);
			const result = createPicker({ models: available, access, selectedModelId: models[0].identifier });
			const fusionRow = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === copilotFusionName)!;
			const row = { readout: fusionRow.querySelector('.action-label')?.textContent, ariaLabel: fusionRow.getAttribute('aria-label') };
			return { rows: listRows(result.popup), row, saved: values.get(fusion.identifier) };
		};
		const expected = {
			rows: [copilotFusionName, '--', 'First', 'Fixed', 'Second'],
			row: { readout: undefined, ariaLabel: 'Copilot Fusion, 10% discount, Picks or combines the best models for your task' },
			saved: { tier: 'hydrafusion' },
		};
		assert.deepStrictEqual({ pinned: open('fast'), notPinned: open(undefined) }, { pinned: expected, notPinned: expected });
	});

	test('a chat on a HydraFusion model is shown on the provider tier of the same name, which moves it to Fusion', async () => {
		const fusion = createFusionModel();
		const providerFusion: ILanguageModelChatMetadataAndIdentifier = {
			...fusion,
			metadata: {
				...fusion.metadata,
				autoModelProviderTiers: true,
				configurationSchema: {
					properties: {
						tier: { type: 'string', group: 'navigation', title: 'Effort Level', enum: ['balance', 'hydrafusion', 'hydrafusion-max'], enumItemLabels: ['Standard', 'High', 'Max'], default: 'balance' },
					},
				},
			},
		};
		const choose = async (hydraFusion: ILanguageModelChatMetadataAndIdentifier, tier: string) => {
			const result = createPicker({ models: [...models, providerFusion, createHydraFusionModel(), createHydraFusionMaxModel()], selectedModelId: hydraFusion.identifier });
			openDetails(result.popup, copilotFusionName);
			const tiers = autoTiers(result.popup);
			const checked = result.popup.querySelector('.tabbed-action-list-details [role="radio"][aria-checked="true"]')?.textContent;
			chooseOption(result.popup, tier);
			await timeout(0);
			return { tiers, checked, selections: result.selections, tier: result.values.get(providerFusion.identifier)?.tier };
		};
		assert.deepStrictEqual({
			high: await choose(createHydraFusionModel(), 'High'),
			max: await choose(createHydraFusionMaxModel(), 'Max'),
		}, {
			high: { tiers: ['Standard', 'High', 'Max'], checked: 'High', selections: ['copilot/auto'], tier: 'hydrafusion' },
			max: { tiers: ['Standard', 'High', 'Max'], checked: 'Max', selections: ['copilot/auto'], tier: 'hydrafusion-max' },
		});
	});

	test('rapid tier edits save in order and report the actual previous values', async () => {
		const auto = createAutoModel();
		const pending = new DeferredPromise<void>();
		const writes: IStringDictionary<unknown>[] = [];
		const result = createPicker({
			models: [auto, ...models],
			beforeSave: async next => { writes.push(next); await pending.p; },
		});
		openDetails(result.popup, 'Auto');
		chooseOption(result.popup, 'Intelligence');
		chooseOption(result.popup, 'Efficiency');
		await timeout(0);
		const before = [...writes];
		await pending.complete();
		await timeout(0);
		const open = !!result.popup.querySelector('.tabbed-action-list-details');
		goBack(result.popup);
		const changes = result.configurationChanges.map(([, , , from, to]) => ({ from, to }));
		const readout = result.popup.querySelector('.chat-model-picker-model[aria-checked="true"] .action-label')?.textContent;
		assert.deepStrictEqual({ open, before, writes, changes, selected: selectedModels(result.popup), readout, selections: result.selections }, {
			open: true,
			before: [{ tier: 'intelligence' }],
			writes: [{ tier: 'intelligence' }, { tier: 'efficiency' }],
			changes: [{ from: 'balance', to: 'intelligence' }, { from: 'intelligence', to: 'efficiency' }],
			selected: ['Auto'], readout: 'Efficiency', selections: [],
		});
	});

	for (const start of ['Auto', 'another provider\'s model'] as const) {
		test(`failed tier saves from ${start} are reported without changing the selected model or preference`, async () => {
			const failure = new Error('Cannot save the routing preference.');
			const auto = createAutoModel();
			const local = model('Local');
			const ollama = { ...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' } };
			const result = createPicker({ models: [auto, ...models, ollama], beforeSave: async () => { throw failure; } });
			if (start !== 'Auto') {
				result.picker.showChat(result.anchor, { ...result.context, selectedModelId: ollama.identifier });
				element(result.popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
			}
			const reported: Error[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(error => reported.push(error));
			try {
				openDetails(result.popup, 'Auto');
				chooseOption(result.popup, 'Intelligence');
				await timeout(0);
			} finally {
				setUnexpectedErrorHandler(previousHandler);
			}
			result.picker.hide();
			result.picker.showChat(result.anchor, { ...result.context, selectedModelId: start === 'Auto' ? auto.identifier : ollama.identifier });
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
			assert.deepStrictEqual({
				reported,
				changes: result.configurationChanges,
				selected: selectedModels(result.popup),
				readout: element(result.popup, '[aria-label^="Auto Details"]').textContent,
				selections: result.selections,
			}, { reported: [failure], changes: [], selected: start === 'Auto' ? ['Auto'] : [], readout: 'Balance', selections: [] });
		});
	}

	for (const newScope of [false, true]) {
		test(`pending Auto tier saves cannot override ${newScope ? 'a reopened picker with a new scope' : 'a model chosen since'}`, async () => {
			const auto = createAutoModel();
			const pending = new DeferredPromise<void>();
			const result = createPicker({ models: [auto, ...models], selectedModelId: models[0].identifier, beforeSave: () => pending.p });
			openDetails(result.popup, 'Auto');
			chooseOption(result.popup, 'Intelligence');
			goBack(result.popup);
			if (newScope) {
				result.picker.hide();
				result.picker.showChat(result.anchor, {
					...result.context, selectedModelId: models[0].identifier,
					configurationAccess: {
						getModelConfiguration: () => undefined,
						getModelConfigurationActions: () => [],
						setModelConfiguration: async () => assert.fail('The new scope must not receive the old write'),
					},
				});
			} else {
				selectRow(result.popup, 'Second');
				reopen(result);
			}
			await pending.complete();
			await timeout(0);
			assert.deepStrictEqual({
				values: result.values.get(auto.identifier),
				selected: selectedModels(result.popup),
				selections: result.selections,
			}, { values: { tier: 'intelligence' }, selected: [newScope ? 'First' : 'Second'], selections: newScope ? [] : [models[1].identifier] });
		});
	}

	test('Auto and HydraFusion lead only the Copilot tab, and search finds HydraFusion', () => {
		const auto = createAutoModel();
		const hydra = createHydraFusionModel();
		const local = model('Local');
		const result = createPicker({
			policyDefault: 'auto', models: [...models, auto, hydra, {
				...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' },
			}]
		});
		const initial = { rows: listRows(result.popup), selected: selectedModels(result.popup), defaults: defaultBadgeModels(result.popup) };
		const autoRow = element(result.popup, '[aria-label^="Auto Details"]').closest('.monaco-list-row')!;
		const autoRowA11y = { hasPopup: autoRow.getAttribute('aria-haspopup'), badge: autoRow.querySelector('.action-item-badge')?.textContent };
		selectRow(result.popup, 'Auto');
		const closed = !result.picker.isVisible;
		reopen(result);
		const reopened = selectedModels(result.popup);
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
		const otherProvider = listRows(result.popup);
		element(result.popup, '[data-id="search"]').click();
		const input = result.popup.querySelector<HTMLInputElement>('input')!;
		input.value = 'HydraFusion';
		input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		const searchResults = Array.from(result.popup.querySelectorAll('.chat-model-picker-model .title'), title => title.textContent);
		selectRow(result.popup, 'HydraFusion');
		assert.deepStrictEqual({ initial, autoRowA11y, closed, reopened, otherProvider, searchResults, selections: result.selections }, {
			initial: { rows: ['Auto', 'HydraFusion', '--', 'First', 'Fixed', 'Second'], selected: ['First'], defaults: ['Auto'] },
			autoRowA11y: { hasPopup: 'dialog', badge: '10% discount' },
			closed: true,
			reopened: ['Auto'],
			otherProvider: ['Local'],
			searchResults: ['HydraFusion'],
			selections: [auto.identifier, hydra.identifier],
		});
	});

	test('HydraFusion that needs a newer VS Code is offered as an update rather than a tier', () => {
		const auto = createAutoModel();
		const local = model('Local');
		const gated = model('Gated');
		const result = createPicker({
			models: [auto, createHydraFusionModel(), { ...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' } }, gated, models[1]],
			showUnavailable: true,
			controlModels: {
				Gated: { label: 'Gated', exists: true, featured: true, minVSCodeVersion: '99.0.0' },
				hydrafusion: { label: 'HydraFusion', exists: true, featured: true, minVSCodeVersion: '99.0.0' },
			},
		});
		const unavailable = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-unavailable'));
		unavailable.forEach(row => row.click());
		openDetails(result.popup, 'Auto');
		assert.deepStrictEqual({
			unavailable: unavailable.map(row => row.querySelector('.title')?.textContent),
			tiers: autoTiers(result.popup),
			selections: result.selections,
		}, {
			unavailable: ['Gated', 'HydraFusion'],
			tiers: ['Efficiency', 'Balance', 'Intelligence'],
			selections: [],
		});
	});

	for (const showUnavailable of [false, true]) {
		test(`version requirements stay scoped to built-in models with unavailable suggestions ${showUnavailable ? 'shown' : 'hidden'}`, () => {
			const gated = model('Gated');
			const compatible = model('Compatible');
			const byok = { ...gated, identifier: 'ollama/Gated', metadata: { ...gated.metadata, name: 'BYOK Gated', vendor: 'ollama' } };
			const result = createPicker({
				models: [gated, compatible, byok],
				selectedModelId: compatible.identifier,
				showUnavailable,
				controlModels: {
					Gated: { label: 'Gated', exists: true, featured: true, minVSCodeVersion: '99.0.0' },
					Compatible: { label: 'Compatible', exists: true, featured: true },
				},
			});
			const gatedRow = Array.from(result.popup.querySelectorAll<HTMLElement>('.monaco-list-row'))
				.find(row => row.querySelector('.title')?.textContent === 'Gated')!;
			const update = gatedRow.textContent?.includes('Update VS Code');
			gatedRow.click();
			const gatedSelections = [...result.selections];
			reopen(result);
			selectRow(result.popup, 'Compatible');
			reopen(result);
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			const byokRows = listRows(result.popup);
			element(result.popup, '.monaco-list-row:not(.separator)').click();

			assert.deepStrictEqual({ update, gatedSelections, byokRows, selections: result.selections }, {
				update: true,
				gatedSelections: [],
				byokRows: ['BYOK Gated'],
				selections: [compatible.identifier, byok.identifier],
			});
		});
	}

	for (const entitlement of [ChatEntitlement.Free, ChatEntitlement.EDU]) {
		test(`${ChatEntitlement[entitlement]} plans show HydraFusion as an unavailable upgrade instead of a tier`, () => {
			const auto = createAutoModel();
			const hydra = createHydraFusionModel();
			// Listed first, so the upsell must not take its name.
			const max = createHydraFusionMaxModel();
			const result = createPicker({
				models: [auto, max, hydra, ...models],
				selectedModelId: auto.identifier,
				entitlement,
				showUnavailable: false,
				controlModels: {},
			});
			result.picker.refresh([auto, max, hydra, ...models]);
			const unavailableHydra = element(result.popup, '.chat-model-picker-unavailable');
			unavailableHydra.click();
			const state = {
				label: unavailableHydra.querySelector('.title')?.textContent,
				upgrade: unavailableHydra.textContent?.includes('Upgrade'),
				selected: selectedModels(result.popup),
			};
			openDetails(result.popup, 'Auto');
			assert.deepStrictEqual({ ...state, tiers: autoTiers(result.popup), selections: result.selections }, {
				label: 'HydraFusion',
				upgrade: true,
				selected: ['Auto'],
				tiers: ['Efficiency', 'Balance', 'Intelligence'],
				selections: [],
			});
		});
	}

	test('a host that says nothing of unavailable models is not offered HydraFusion as an upgrade', () => {
		const available = [createAutoModel(), createHydraFusionModel(), ...models];
		const result = createPicker({ models: available, selectedModelId: available[0].identifier, entitlement: ChatEntitlement.Free, showUnavailable: false, controlModels: {} });
		result.picker.refresh(available);
		const chat = !!result.popup.querySelector('.chat-model-picker-unavailable');
		result.picker.hide();
		result.picker.show(result.anchor, { models: result.context.models, selectedModelId: result.context.selectedModelId, onSelect: result.context.onSelect });
		result.picker.refresh(available);
		assert.deepStrictEqual({ chat, form: !!result.popup.querySelector('.chat-model-picker-unavailable'), rows: listRows(result.popup).includes('Auto') }, { chat: true, form: false, rows: true });
	});

	test('a setting with more choices than fit in a row shows them in two', () => {
		const rows = (levels: readonly string[]) => {
			const base = model('Levels');
			const { popup } = createPicker({
				models: [{ ...base, metadata: { ...base.metadata, configurationSchema: { properties: { effort: { type: 'string', group: 'navigation', enum: [...levels], default: levels[0] } } } } }],
				details: 'copilot/Levels',
			});
			const counts = [0];
			for (const child of element(popup, '.chat-model-card .monaco-custom-radio').children) {
				if (child.classList.contains('monaco-radio-row-break')) {
					counts.push(0);
				} else if (child.getAttribute('role') === 'radio') {
					counts[counts.length - 1]++;
				}
			}
			return counts;
		};
		const levels = ['Low', 'Medium', 'High', 'Extra High', 'Max'];
		assert.deepStrictEqual({ six: rows(['None', ...levels]), sixLonger: rows(['Default', ...levels]), seven: rows(['None', 'Minimal', ...levels]) }, { six: [6], sixLonger: [3, 3], seven: [4, 3] });
	});

	test('a host without settings of its own shows and changes the user\'s, and follows changes made elsewhere', async () => {
		const configurable = model('Configurable');
		const result = createPicker({ models: [configurable, models[1]], selectedModelId: models[1].identifier });
		result.picker.hide();
		result.picker.show(result.anchor, { models: [configurable, models[1]], selectedModelId: models[1].identifier, onSelect: result.context.onSelect });
		const details = () => element(result.popup, '[aria-label^="Configurable Details"]');
		const before = details().textContent;
		await result.languageModelsService.setModelConfiguration(configurable.identifier, { effort: 'high' });
		const changedElsewhere = details().textContent;
		details().click();
		[...result.popup.querySelectorAll<HTMLElement>('.chat-model-card [role="radio"]')].find(choice => choice.textContent === 'Low')!.click();
		await timeout(0);
		assert.deepStrictEqual({ before, changedElsewhere, saved: result.languageModelsService.getModelConfiguration(configurable.identifier), selections: result.selections, selectionSources: result.selectionSources }, {
			before: 'Low \u00b7 32K', changedElsewhere: 'High \u00b7 32K', saved: { effort: 'low' }, selections: [configurable.identifier], selectionSources: ['user'],
		});
	});

	test('Free plans do not upsell HydraFusion while Fusion presents it', () => {
		const fusion = createFusionModel();
		const hydra = createHydraFusionModel();
		const result = createPicker({
			models: [fusion, hydra, ...models],
			selectedModelId: fusion.identifier,
			entitlement: ChatEntitlement.Free,
			showUnavailable: false,
			controlModels: {
				hydrafusion: { label: 'HydraFusion', exists: true, featured: true },
			},
		});
		assert.strictEqual(result.popup.querySelector('.chat-model-picker-unavailable'), null);
	});

	test('Free plans remove the synthesized HydraFusion upgrade when the live model is removed', () => {
		const auto = createAutoModel();
		const hydra = createHydraFusionModel();
		const result = createPicker({
			models: [auto, hydra, ...models],
			selectedModelId: auto.identifier,
			entitlement: ChatEntitlement.Free,
			showUnavailable: false,
			controlModels: {},
		});
		assert.ok(result.popup.querySelector('.chat-model-picker-unavailable'));
		result.picker.refresh([auto, ...models]);
		assert.strictEqual(result.popup.querySelector('.chat-model-picker-unavailable'), null);
	});

	test('resolving an open picker to Free replaces HydraFusion with an unavailable upgrade', () => {
		const auto = createAutoModel();
		const hydra = createHydraFusionModel();
		const result = createPicker({
			models: [auto, hydra, ...models],
			selectedModelId: auto.identifier,
			entitlement: ChatEntitlement.Unknown,
			showUnavailable: true,
			controlModels: {
				hydrafusion: { label: 'HydraFusion', exists: true, featured: true },
			},
			controlManifest: {
				free: { hydrafusion: { label: 'HydraFusion', exists: true, featured: true } },
				paid: { hydrafusion: { label: 'HydraFusion', exists: true, featured: true } },
			},
		});
		const before = listRows(result.popup);
		result.setEntitlement(ChatEntitlement.Free);
		const unavailableHydra = element(result.popup, '.chat-model-picker-unavailable');
		assert.deepStrictEqual({
			before,
			label: unavailableHydra.querySelector('.title')?.textContent,
			upgrade: unavailableHydra.textContent?.includes('Upgrade'),
			selected: selectedModels(result.popup),
			selections: result.selections,
		}, {
			before: ['Auto', 'HydraFusion', '--', 'First', 'Fixed', 'Second'],
			label: 'HydraFusion',
			upgrade: true,
			selected: ['Auto'],
			selections: [],
		});
	});

	test('an admin-locked model links Contact Admin to the organization help page when one is set, else to GitHub settings', () => {
		const adminLink = (organizationSupport?: IModelPickerOrganizationSupport, manageSettingsUrl?: string) => {
			const result = createPicker({
				entitlement: ChatEntitlement.Business,
				showUnavailable: true,
				controlModels: { locked: { label: 'Locked', featured: true, exists: false } },
				organizationSupport,
				manageSettingsUrl,
			});
			const row = element(result.popup, '.chat-model-picker-unavailable');
			const link = row.querySelector<HTMLElement>('.description a');
			const state = { text: row.querySelector('.description')?.textContent, href: link?.dataset.href, title: link?.title };
			result.picker.hide();
			return state;
		};
		const support = { url: 'https://example.com/help(copilot)?topic=foo\\_bar', tooltip: 'Opens your organization\'s help page (example.com)' };
		assert.deepStrictEqual({
			noLink: adminLink(),
			githubFallback: adminLink(undefined, 'https://github.com/settings/copilot/features'),
			withSupport: adminLink(support, 'https://github.com/settings/copilot/features'),
		}, {
			noLink: { text: 'Contact Admin', href: undefined, title: undefined },
			githubFallback: { text: 'Contact Admin', href: 'https://github.com/settings/copilot/features', title: 'https://github.com/settings/copilot/features' },
			withSupport: { text: 'Contact Admin', href: 'https://example.com/help%28copilot%29?topic=foo%5C_bar', title: 'Opens your organization\'s help page (example.com)' },
		});
	});

	test('resolving an open picker to Free replaces a selected HydraFusion with Auto', () => {
		const auto = createAutoModel();
		const hydra = createHydraFusionModel();
		const result = createPicker({
			models: [auto, hydra, ...models],
			selectedModelId: hydra.identifier,
			entitlement: ChatEntitlement.Unknown,
			showUnavailable: true,
			controlModels: {
				hydrafusion: { label: 'HydraFusion', exists: true, featured: true },
			},
			controlManifest: {
				free: { hydrafusion: { label: 'HydraFusion', exists: true, featured: true } },
				paid: { hydrafusion: { label: 'HydraFusion', exists: true, featured: true } },
			},
		});
		const before = selectedModels(result.popup);
		result.setEntitlement(ChatEntitlement.Free);
		assert.deepStrictEqual({
			before,
			upgrade: element(result.popup, '.chat-model-picker-unavailable').textContent?.includes('Upgrade'),
			selected: selectedModels(result.popup),
			after: element(result.popup, '[aria-label^="Auto Details"]').textContent,
			selections: result.selections,
			selectionSources: result.selectionSources,
		}, {
			before: ['HydraFusion'],
			upgrade: true,
			selected: ['Auto'],
			after: 'Balance',
			selections: [auto.identifier],
			selectionSources: ['automatic'],
		});
	});

	test('without models the Copilot tab explains why, with the placeholder\'s own icon and action and nothing to search', () => {
		let trustRequests = 0;
		const result = createPicker({
			models: [],
			providerPlaceholders: [{
				vendor: 'copilot',
				label: 'Restricted Mode',
				icon: Codicon.workspaceUntrusted,
				message: 'Trust this workspace to enable models.',
				action: { label: 'Trust Workspace', run: () => trustRequests++ },
			}],
		});
		const welcome = element(result.popup, '.chat-model-picker-welcome');
		element(welcome, '.monaco-button').click();
		assert.deepStrictEqual({
			tabs: Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			icon: !!welcome.querySelector(`.chat-model-picker-welcome-icon${ThemeIcon.asCSSSelector(Codicon.workspaceUntrusted)}`),
			text: Array.from(welcome.querySelectorAll('.chat-model-picker-welcome-title, .chat-model-picker-welcome-message, .monaco-button'), part => part.textContent),
			tabBarActions: Array.from(result.popup.querySelectorAll<HTMLElement>('.tabbed-action-list-tabbar-action'))
				.filter(action => action.style.display !== 'none')
				.map(action => action.dataset.id),
			trustRequests,
		}, {
			tabs: ['Copilot'],
			icon: true,
			text: ['Restricted Mode', 'Trust this workspace to enable models.', 'Trust Workspace'],
			tabBarActions: [],
			trustRequests: 1,
		});
	});

	test('Auto-only plans list Auto beside unavailable models and retain provider navigation', () => {
		const result = createPicker({
			models: [createAutoModel()],
			showUnavailable: true,
			controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
			providerPlaceholders: [{ vendor: 'ollama', label: 'Ollama', message: 'Add a model.' }],
		});
		const initial = {
			tabs: Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			selected: selectedModels(result.popup),
			unavailable: result.popup.textContent?.includes('Locked Model'),
		};
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
		assert.deepStrictEqual({ initial, emptyProvider: !!result.popup.querySelector('.tabbed-action-list-empty'), selections: result.selections }, {
			initial: { tabs: ['Copilot', 'Ollama'], selected: ['Auto'], unavailable: true },
			emptyProvider: true,
			selections: [],
		});
	});

	test('Free and Student plans head the models that Auto-only access lacks as upgrades, below Auto', () => {
		const rows = [ChatEntitlement.Free, ChatEntitlement.EDU].map(entitlement => listRows(createPicker({
			models: [createAutoModel()],
			entitlement,
			showUnavailable: true,
			controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
		}).popup));
		assert.deepStrictEqual(rows, Array(2).fill(['Auto', '--Upgrade for More Models', 'Locked Model']));
	});

	test('Free and Student plans keep the Copilot tab for upgrades when Copilot relays no selectable model', () => {
		const local = model('Local');
		const result = Object.fromEntries([ChatEntitlement.Free, ChatEntitlement.EDU, ChatEntitlement.Pro].map(entitlement => {
			const { popup, selections } = createPicker({
				models: [{ ...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' } }],
				selectedModelId: createAutoModel().identifier,
				entitlement,
				showUnavailable: true,
				controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
			});
			const tabs = Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label'));
			const initialRows = listRows(popup);
			element(popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			return [ChatEntitlement[entitlement], { tabs, initialRows, providerRows: listRows(popup), selections }];
		}));
		assert.deepStrictEqual(result, {
			Free: { tabs: ['Copilot', 'Ollama'], initialRows: ['--Upgrade for More Models', 'Locked Model'], providerRows: ['Local'], selections: [] },
			EDU: { tabs: ['Copilot', 'Ollama'], initialRows: ['--Upgrade for More Models', 'Locked Model'], providerRows: ['Local'], selections: [] },
			Pro: { tabs: ['Ollama'], initialRows: ['Local'], providerRows: ['Local'], selections: [] },
		});
	});

	test('HydraFusion alone keeps its own row in the Copilot tab, without Details', () => {
		const hydra = createHydraFusionModel();
		const { popup, selections } = createPicker({ models: [hydra], selectedModelId: hydra.identifier });
		assert.deepStrictEqual({
			tabs: Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			rows: listRows(popup),
			selected: selectedModels(popup),
			actions: popup.querySelectorAll('.chat-model-picker-model .action-label').length,
			selections,
		}, {
			tabs: ['Copilot'],
			rows: ['HydraFusion'],
			selected: ['HydraFusion'],
			actions: 0,
			selections: [],
		});
	});

	/** The direct-selection model the Copilot agent host publishes for an installed on-device model, with its thinking level when it has one. */
	function onDeviceModel(alias: string, name: string, thinkingLevel?: IModelConfigPropertySchema): ILanguageModelChatMetadataAndIdentifier {
		return {
			identifier: `${SessionType.AgentHostCopilot}:vscode-on-device/${alias}`,
			metadata: upcastPartial<ILanguageModelChatMetadata>({
				id: `vscode-on-device/${alias}`, name, family: alias, vendor: SessionType.AgentHostCopilot, version: '1',
				targetChatSessionType: SessionType.AgentHostCopilot, modelGroup: { id: 'vscode-on-device' },
				configurationSchema: thinkingLevel && { properties: { thinkingLevel } },
			}),
		};
	}

	function onDeviceFamily(familyId: string, displayName: string, overrides: Partial<ILocalModelFamilyV1>): ILocalModelFamilyV1 {
		return { familyId, capiId: familyId, autoCapable: true, displayName, usage: { runningStreams: 0, boundDirectChats: 0, liveAutoRoutes: 0 }, consentGiven: true, ...overrides };
	}

	function onDeviceInstall(model: ILanguageModelChatMetadataAndIdentifier): ILocalModelFamilyV1['install'] {
		return { contentId: model.metadata.id, adopted: false, owned: true, modelId: model.metadata.id };
	}

	const exampleFlash = onDeviceModel('Example-Flash', 'Example Flash 1.0', { type: 'string', group: 'navigation', enum: ['low', 'medium', 'high'], enumItemLabels: ['Low', 'Medium', 'High'], default: 'medium' });
	const qwen = onDeviceModel('Qwen-Coder', 'Qwen Coder');
	const onDeviceOffer = { fit: 'full', requiredGpuBytes: 60e9, downloadBytes: 56.7e9, peakDiskBytes: 60e9 } as const;
	/** Example Flash is loaded and ready with its context sizes and a thinking level, Qwen is installed but not loaded, one model downloads and one is offered. */
	function onDeviceStatus(overrides: Partial<ILocalModelStatusV1> = {}): ILocalModelStatusV1 {
		return {
			schemaVersion: 1,
			device: { confidence: 'measured' },
			runtime: { version: 'b11459' },
			catalog: { state: 'ready', registries: { azureml: 'ready' } },
			families: [
				onDeviceFamily('example-flash', exampleFlash.metadata.name, { install: onDeviceInstall(exampleFlash), context: { tokens: 131072, options: [{ tokens: 65536, gpuBytes: 56e9 }, { tokens: 131072, gpuBytes: 58e9 }] } }),
				onDeviceFamily('qwen', qwen.metadata.name, { install: onDeviceInstall(qwen) }),
				onDeviceFamily('vision', 'Example Vision 7B', { offer: onDeviceOffer, operation: { id: 'op1', kind: 'setup', state: 'running', resumeOnStartup: true, phase: 'downloading', completedBytes: 42, totalBytes: 100 } }),
				onDeviceFamily('mini', 'Example Mini 3B', { offer: onDeviceOffer }),
			],
			active: { familyId: 'example-flash', contentId: exampleFlash.metadata.id, servingGeneration: 1, server: 'ready', autoEligible: true },
			useInAuto: true,
			...overrides,
		};
	}

	function onDevicePresentation(status = onDeviceStatus()): IModelPickerLocalModels {
		const presentation = createLocalModelPickerPresentation(status, { run: () => { } });
		assert.ok(presentation);
		return presentation;
	}

	const ollamaModel: ILanguageModelChatMetadataAndIdentifier = { ...model('Local'), identifier: 'ollama/local', metadata: { ...model('Local').metadata, vendor: 'ollama' } };
	/** Copilot's Auto and models, which size the popup tall enough to show every on-device row. */
	const copilotModels = [createAutoModel(), ...models];
	const copilotRows = ['Auto', '--', 'First', 'Fixed', 'Second'];

	function tabState(popup: HTMLElement) {
		return {
			tabs: Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			active: popup.querySelector('.chat-model-picker-tabbar [role="radio"][aria-checked="true"]')?.getAttribute('aria-label'),
			// A focused row with a hover shows its panel, whose menu is a list of its own.
			rows: listRows(popup).filter((_, index) => !popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row')[index].closest('.action-list-submenu-panel')),
		};
	}

	test('on-device models get a tab of their own after Copilot, which lists none of them, and only once a user has opted in; until then they stay out of the cloud tabs', () => {
		const [auto, copilot] = copilotModels;
		const shown = (selectedModelId: string, localModels: IModelPickerLocalModels | undefined) => {
			const { popup, dismiss } = createPicker({ models: [...copilotModels, ollamaModel, exampleFlash, qwen], selectedModelId, localModels });
			const result = tabState(popup);
			dismiss();
			return result;
		};
		const tabs = ['Copilot', 'On This Device', 'Ollama'];
		assert.deepStrictEqual({
			auto: shown(auto.identifier, onDevicePresentation()),
			manual: shown(copilot.identifier, onDevicePresentation()),
			onDevice: shown(qwen.identifier, onDevicePresentation()),
			notOptedIn: shown(copilot.identifier, undefined),
		}, {
			auto: { tabs, active: 'Copilot', rows: copilotRows },
			manual: { tabs, active: 'Copilot', rows: copilotRows },
			onDevice: { tabs, active: 'On This Device', rows: ['Example Flash 1.0', 'Qwen Coder', 'Example Vision 7B', 'Example Mini 3B'] },
			notOptedIn: { tabs: ['Copilot', 'Ollama'], active: 'Copilot', rows: copilotRows },
		});
	});

	test('the On This Device tab lists each family once on a single line, and an installed one selects its model', () => {
		const { popup, selections, picker } = createPicker({ models: [...copilotModels, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation() });
		const rows = () => Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row.action'));
		const snapshot = rows().map(row => ({
			title: row.querySelector('.title')?.textContent,
			badge: row.querySelector('.action-item-badge')?.textContent,
			// The state is only read out: the row shows no text beside the name.
			label: row.getAttribute('aria-label'),
			text: [row.querySelector('.description')?.textContent, row.querySelector('.detail')?.textContent].join(''),
			check: !!row.querySelector('.codicon-check'),
			checked: row.getAttribute('aria-checked'),
			popup: row.getAttribute('aria-haspopup'),
			actions: Array.from(row.querySelectorAll('.action-list-item-toolbar .action-label'), action => action.getAttribute('aria-label')),
			toggle: row.querySelector('.action-list-item-inline-toggle-label')?.textContent,
		}));
		rows().find(row => row.querySelector('.title')?.textContent === 'Qwen Coder')?.click();
		assert.deepStrictEqual({ rows: snapshot, selections, visible: picker.isVisible }, {
			rows: [
				{ title: 'Example Flash 1.0', badge: 'Active', label: 'Example Flash 1.0, Active, Effort Level: Medium, Context: 128K, No usage limit', text: '', check: true, checked: 'true', popup: 'dialog', actions: ['Example Flash 1.0 Details, Medium \u00b7 128K'], toggle: undefined },
				{ title: 'Qwen Coder', badge: '', label: 'Qwen Coder, Not loaded', text: '', check: false, checked: 'false', popup: 'dialog', actions: ['Qwen Coder Details'], toggle: undefined },
				{ title: 'Example Vision 7B', badge: '', label: 'Example Vision 7B, Not downloaded, Downloading 42%', text: '', check: false, checked: 'false', popup: 'dialog', actions: ['Example Vision 7B Details, Downloading 42%'], toggle: undefined },
				{ title: 'Example Mini 3B', badge: '', label: 'Example Mini 3B, Not downloaded, 52.8 GB download', text: '', check: false, checked: 'false', popup: 'dialog', actions: ['Download Example Mini 3B'], toggle: undefined },
			],
			selections: [qwen.identifier],
			visible: false,
		});
	});

	test('an on-device row too slow for Auto names Copilot Fusion when Auto is presented that way', () => {
		const status = onDeviceStatus();
		const localModels = onDevicePresentation({ ...status, active: { ...status.active!, autoEligible: false } });
		const label = (auto: ILanguageModelChatMetadataAndIdentifier) => {
			const { popup, dismiss } = createPicker({ models: [auto, ...models, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels });
			const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row.action')).find(candidate => candidate.querySelector('.title')?.textContent === exampleFlash.metadata.name);
			dismiss();
			return row?.getAttribute('aria-label');
		};
		assert.deepStrictEqual({ auto: label(createAutoModel()), fusion: label(createFusionModel()) }, {
			auto: 'Example Flash 1.0, Active, Effort Level: Medium, Context: 128K, Too slow for Auto',
			fusion: 'Example Flash 1.0, Active, Effort Level: Medium, Context: 128K, Too slow for Copilot Fusion',
		});
	});

	test('Right Arrow on an on-device row opens its detail page, and Back returns to the row', async () => {
		const { popup } = createPicker({ models: [...copilotModels, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation() });
		const list = element(popup, '.chat-model-picker-tabbed .monaco-list');
		const detailsButton = element(popup, `[role="button"][aria-label^="${exampleFlash.metadata.name} Details"]`);
		const right = new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true });
		list.dispatchEvent(right);
		const opened = { prevented: right.defaultPrevented, page: localModelPage(popup)?.name };
		goBack(popup);
		await timeout(0);
		assert.deepStrictEqual({
			buttonPopup: detailsButton.getAttribute('aria-haspopup'),
			opened,
			listFocused: document.activeElement === list,
			focusedRow: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
		}, {
			buttonPopup: 'dialog',
			opened: { prevented: true, page: exampleFlash.metadata.name },
			listFocused: true,
			focusedRow: exampleFlash.metadata.name,
		});
	});

	test('search finds on-device models under the name of their tab', () => {
		const { popup } = createPicker({ models: [...copilotModels, ollamaModel, exampleFlash, qwen], localModels: onDevicePresentation() });
		element(popup, '[data-id="search"]').click();
		// Each query narrows the results to rows that fit beside one another in the popup.
		const search = (query: string) => {
			const input = popup.querySelector<HTMLInputElement>('input')!;
			input.value = query;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			return Array.from(popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row.action'), row => ({
				title: row.querySelector('.title')?.textContent,
				badge: row.querySelector('.action-item-badge')?.textContent,
				details: !!row.querySelector('.action-list-item-toolbar .action-label'),
			}));
		};
		assert.deepStrictEqual(['Auto', 'Example Flash', 'Qwen', 'Local'].map(search), [
			[{ title: 'Auto', badge: 'Copilot', details: true }],
			[{ title: 'Example Flash 1.0', badge: 'On This Device', details: true }],
			[{ title: 'Qwen Coder', badge: 'On This Device', details: true }],
			[{ title: 'Local', badge: 'Ollama', details: true }],
		]);
	});

	test('a comparison leaves out the On This Device tab', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({ title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: [], multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false }, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup } = createPicker({ models: [...copilotModels, ollamaModel, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation(), comparison });
		const before = tabState(popup);
		element(popup, '[aria-label="Compare Models"]').click();
		const { tabs, active } = tabState(popup);
		// Counted from the set size, since the comparison footer may scroll some choices out of view.
		const offered = Number(popup.querySelector('[role="menuitemcheckbox"]')?.getAttribute('aria-setsize') ?? 0);
		assert.deepStrictEqual({ before, comparing: { tabs, active, offered } }, {
			before: { tabs: ['Copilot', 'On This Device', 'Ollama'], active: 'On This Device', rows: ['Example Flash 1.0', 'Qwen Coder', 'Example Vision 7B', 'Example Mini 3B'] },
			comparing: { tabs: ['Copilot', 'Ollama'], active: 'Copilot', offered: 3 },
		});
	});

	test('status updates refresh the On This Device tab in place, and the picker returns to Copilot when the tab goes away', () => {
		const { popup, picker } = createPicker({ models: [...copilotModels, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation() });
		const list = element(popup, '.chat-model-picker-tabbed .monaco-list');
		list.focus();
		list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
		const focusedRow = () => popup.querySelector('.chat-model-picker-tabbed .monaco-list-row.focused')?.querySelector('.title')?.textContent;
		// On-device rows have no hover or menu beside the list.
		const panels = () => Array.from(popup.querySelectorAll('.action-list-submenu-panel'), panel => panel.textContent).join('');
		const before = { ...tabState(popup), focused: focusedRow(), panels: panels() };
		// Qwen is being swapped in, and the download moved on.
		const swapping = onDeviceStatus();
		picker.setHostTab(localModelTab(onDevicePresentation({
			...swapping,
			active: { ...swapping.active!, swapTo: 'qwen' },
			families: swapping.families.map(family => family.operation ? { ...family, operation: { ...family.operation, completedBytes: 80 } } : family),
		})));
		const updated = { ...tabState(popup), focused: focusedRow(), panels: panels(), states: Array.from(popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row.action'), row => row.getAttribute('aria-label')) };
		picker.setHostTab(undefined);
		const gone = tabState(popup);
		assert.deepStrictEqual({ before, updated, gone: { tabs: gone.tabs.includes('On This Device'), active: gone.active } }, {
			before: { tabs: ['Copilot', 'On This Device'], active: 'On This Device', rows: ['Example Flash 1.0', 'Qwen Coder', 'Example Vision 7B', 'Example Mini 3B'], focused: 'Qwen Coder', panels: '' },
			updated: {
				tabs: ['Copilot', 'On This Device'], active: 'On This Device', rows: ['Example Flash 1.0', 'Qwen Coder', 'Example Vision 7B', 'Example Mini 3B'], focused: 'Qwen Coder', panels: '',
				states: ['Example Flash 1.0, Active, Effort Level: Medium, Context: 128K, No usage limit', 'Qwen Coder, Loading model…', 'Example Vision 7B, Not downloaded, Downloading 80%', 'Example Mini 3B, Not downloaded, 52.8 GB download'],
			},
			gone: { tabs: false, active: 'Copilot' },
		});
	});

	/** The detail page shown over the list: its heading, the state it gives screen readers, header icons and buttons. */
	function localModelPage(popup: HTMLElement) {
		const page = popup.querySelector<HTMLElement>('.tabbed-action-list-details');
		return page ? {
			label: page.getAttribute('aria-label'),
			name: page.querySelector('.chat-model-card-name')?.textContent,
			state: page.querySelector('.chat-model-card-name')?.getAttribute('aria-description'),
			choices: Array.from(page.querySelectorAll('.chat-local-model-card [role="radiogroup"]'), group => group.getAttribute('aria-label')),
			icons: Array.from(page.querySelectorAll('.chat-model-card-actions .action-label'), action => action.getAttribute('aria-label')),
			buttons: Array.from(page.querySelectorAll('.chat-local-model-card .monaco-button:not([role="radio"])'), button => button.textContent),
			focused: document.activeElement === page,
		} : undefined;
	}

	test('the readout of a selected on-device model opens its family\'s detail page, and Back returns to its row', () => {
		const { popup } = createPicker({ models: [createAutoModel(), model('First'), exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation(), details: exampleFlash.identifier });
		const page = localModelPage(popup);
		goBack(popup);
		assert.deepStrictEqual({ page, tab: tabState(popup).active, focused: document.activeElement?.getAttribute('aria-label') }, {
			page: { label: 'Example Flash 1.0 Details', name: 'Example Flash 1.0', state: 'Ready', choices: ['Effort Level', 'Context'], icons: ['Stop Example Flash 1.0', 'Remove Example Flash 1.0...'], buttons: [], focused: true },
			tab: 'On This Device',
			focused: 'Example Flash 1.0 Details, Medium \u00b7 128K',
		});
	});

	test('the detail page sets an on-device model\'s thinking level for the chat, reports it, and its row shows it', async () => {
		const { popup, values, configurationChanges } = createPicker({ models: [createAutoModel(), model('First'), exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation(), details: exampleFlash.identifier });
		Array.from(popup.querySelectorAll<HTMLElement>('[aria-label="Effort Level"] [role="radio"]')).find(option => option.textContent === 'High')!.click();
		await timeout(0);
		goBack(popup);
		await timeout(0);
		const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row.action')).find(candidate => candidate.querySelector('.title')?.textContent === exampleFlash.metadata.name);
		assert.deepStrictEqual({
			saved: values.get(exampleFlash.identifier),
			changes: configurationChanges.map(([changed, group, key, from, to]) => [changed.identifier, group, key, from, to]),
			summary: row?.querySelector('.action-list-item-toolbar .action-label')?.textContent,
		}, {
			saved: { thinkingLevel: 'high' },
			changes: [[exampleFlash.identifier, 'navigation', 'thinkingLevel', 'medium', 'high']],
			summary: 'High \u00b7 128K',
		});
	});

	test('a family that needs setup opens its detail page from its row, its Download button or by id, and the picker stays open', () => {
		const { popup, picker, selections } = createPicker({ models: [createAutoModel(), model('First'), exampleFlash, qwen], selectedModelId: model('First').identifier, localModels: onDevicePresentation() });
		picker.openWithFilter({ hostTabDetailsId: 'mini' });
		const byId = { tab: tabState(popup).active, page: localModelPage(popup) };
		goBack(popup);
		const row = () => Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row.action')).find(candidate => candidate.querySelector('.title')?.textContent === 'Example Mini 3B')!;
		row().click();
		const byRow = localModelPage(popup)?.name;
		goBack(popup);
		element(row(), '[role="button"][aria-label="Download Example Mini 3B"]').click();
		const byDetails = localModelPage(popup)?.name;
		assert.deepStrictEqual({ byId, byRow, byDetails, visible: picker.isVisible, selections }, {
			byId: { tab: 'On This Device', page: { label: 'Example Mini 3B Details', name: 'Example Mini 3B', state: 'Not set up', choices: [], icons: [], buttons: ['Download'], focused: true } },
			byRow: 'Example Mini 3B',
			byDetails: 'Example Mini 3B',
			visible: true,
			selections: [],
		});
	});

	test('a shown detail page follows its family\'s status and returns to the list when the family is gone', () => {
		const { popup, picker } = createPicker({ models: [...copilotModels, exampleFlash, qwen], selectedModelId: exampleFlash.identifier, localModels: onDevicePresentation() });
		// A model that isn't downloaded: its Download button opens the page.
		element(popup, '[role="button"][aria-label="Download Example Mini 3B"]').click();
		const status = onDeviceStatus();
		const downloading = { ...status, families: status.families.map(family => family.familyId === 'mini' ? { ...family, operation: { id: 'op3', kind: 'setup', state: 'running', resumeOnStartup: true, phase: 'downloading', completedBytes: 10, totalBytes: 100 } as const } : family) };
		picker.setHostTab(localModelTab(onDevicePresentation(downloading)));
		const updated = localModelPage(popup);
		picker.setHostTab(localModelTab(onDevicePresentation({ ...status, families: status.families.filter(family => family.familyId !== 'mini') })));
		assert.deepStrictEqual({ updated: { state: updated?.state, icons: updated?.icons, buttons: updated?.buttons }, gone: localModelPage(popup), rows: tabState(popup).rows }, {
			updated: { state: 'Downloading 10%', icons: ['Downloading Example Mini 3B 10%, Pause'], buttons: [] },
			gone: undefined,
			rows: ['Example Flash 1.0', 'Qwen Coder', 'Example Vision 7B'],
		});
	});

	for (const { name, routing, requested, expected } of [
		{ name: 'Auto with tiers', routing: [createAutoModel()], requested: 'auto', expected: { model: 'Auto', groups: ['Optimize for'] } },
		{ name: 'Auto without a schema', routing: [model('auto', false)], requested: 'auto', expected: { model: 'auto', groups: [] } },
		{ name: 'HydraFusion as Fusion\'s tier', routing: [createFusionModel(), createHydraFusionModel()], requested: 'hydrafusion', expected: { model: copilotFusionName, groups: ['Effort Level'] } },
		{ name: 'HydraFusion with Default and Max', routing: [createAutoModel(), createHydraFusionModel(), createHydraFusionMaxModel()], requested: 'hydrafusion-max', expected: { model: 'HydraFusion', groups: ['Copilot Fusion effort level'] } },
		{ name: 'HydraFusion without HydraFusion Max', routing: [createAutoModel(), createHydraFusionModel()], requested: 'hydrafusion', expected: undefined },
		{ name: 'HydraFusion without an Auto to join', routing: [createHydraFusionModel()], requested: 'hydrafusion', expected: undefined },
	]) {
		test(`${name} ${expected ? `opens ${expected.model}'s Details` : 'has no Details'} from the chat input, the list, and search`, () => {
			const { picker, popup, anchor, context, selections } = createPicker({ models: [...routing, ...models], details: `copilot/${requested}` });
			const details = () => {
				const page = popup.querySelector('.tabbed-action-list-details');
				return page ? {
					dialog: page.getAttribute('aria-label'),
					model: page.querySelector('.chat-model-card-name')?.textContent,
					groups: Array.from(page.querySelectorAll('[role="radiogroup"]'), group => group.getAttribute('aria-label')),
				} : undefined;
			};
			const direct = details();
			if (direct) {
				goBack(popup);
			}
			const label = expected?.model ?? 'HydraFusion';
			const listAction = !!popup.querySelector(`[aria-label^="${label} Details"]`);
			element(popup, '[data-id="search"]').click();
			const input = popup.querySelector<HTMLInputElement>('input')!;
			input.value = label;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			const searchAction = !!popup.querySelector(`[aria-label^="${label} Details"]`);
			picker.hide();
			picker.showChat(anchor, context, `copilot/${requested}`, true);
			const expectedDetails = expected && { dialog: `${expected.model} Details`, ...expected };
			assert.deepStrictEqual({ direct, listAction, searchAction, reopened: details(), selections }, {
				direct: expectedDetails, listAction: !!expected, searchAction: !!expected, reopened: expectedDetails, selections: [],
			});
		});
	}

	/** A model router as the Copilot agent host lists it, with what it is for. */
	function routerModel(name: string, description: string): ILanguageModelChatMetadataAndIdentifier {
		const id = `model-router:${name.toLowerCase()}`;
		return {
			identifier: `copilot/${id}`,
			metadata: {
				...model(name, false).metadata, id, detail: 'Model router', tooltip: description,
				detailsResource: URI.file(`/routers/${name.toLowerCase()}.model-router.yaml`), modelRouterRoutes: [{ model: 'First' }, { model: 'Second' }],
			},
		};
	}

	test('model routers get a tab of their own after every provider, none of which lists them; a row is its name alone, with what it is for in its tooltip, and the last row starts a new one', () => {
		const daily = routerModel('Daily', 'First to build, Second for quick questions.');
		const review = routerModel('Review', 'A second opinion.');
		let created = 0;
		// Copilot's models size the popup, here tall enough to show every router row.
		const result = createPicker({ models: [...copilotModels, model('Third'), model('Fourth'), daily, review, ollamaModel], selectedModelId: daily.identifier, pinnedModelIds: [review.identifier], onCreateModelRouter: () => created++ });
		const routers = {
			...tabState(result.popup),
			descriptions: Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row .detail'), detail => detail.textContent).filter(Boolean),
			heights: Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row.chat-model-picker-model'), row => row.style.height),
		};
		const newRouter = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row')).find(row => row.querySelector('.title')?.textContent === 'New Router...');
		// It runs a command, so it is not announced as one of the choices around it.
		const newRouterRole = newRouter?.getAttribute('role');
		newRouter?.click();
		const afterNewRouter = { role: newRouterRole, created, visible: result.picker.isVisible };
		reopen(result);
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
		const copilot = listRows(result.popup);
		element(result.popup, '[data-id="search"]').click();
		const input = result.popup.querySelector<HTMLInputElement>('input')!;
		input.value = 'Daily';
		input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		const found = Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row.action'), row => ({
			title: row.querySelector('.title')?.textContent,
			badge: row.querySelector('.action-item-badge')?.textContent,
			description: row.querySelector('.detail')?.textContent,
		}));
		assert.deepStrictEqual({ routers, afterNewRouter, copilot, found }, {
			routers: {
				tabs: ['Copilot', 'Ollama', 'Routers'],
				active: 'Routers',
				rows: ['--Pinned', 'Review', 'Daily', '--', 'New Router...'],
				descriptions: [],
				heights: ['24px', '24px'],
			},
			afterNewRouter: { role: 'menuitem', created: 1, visible: false },
			copilot: ['Auto', '--', 'First', 'Fixed', 'Fourth', 'Second', 'Third'],
			found: [{ title: 'Daily', badge: 'Routers', description: '' }],
		});
	});

	test('a model router with a warning shows it on its row, and beside its description in its Details', () => {
		const daily = routerModel('Daily', 'First to build, Second for quick questions.');
		const warning = 'Route 2 (gone) is skipped.';
		const warned: ILanguageModelChatMetadataAndIdentifier = { ...daily, metadata: { ...daily.metadata, statusIcon: Codicon.warning, warningText: { modelRouter: warning } } };
		const { popup } = createPicker({ models: [...copilotModels, warned], selectedModelId: warned.identifier });
		const row = Array.from(popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row .detail'), detail => detail.textContent).filter(Boolean);
		openDetails(popup, 'Daily');
		assert.deepStrictEqual({
			row,
			description: element(popup, '.chat-model-card-description').textContent,
			warning: element(popup, '.chat-model-card .chat-model-hover-warning-text').textContent,
		}, {
			row: [warning],
			description: 'First to build, Second for quick questions.',
			warning,
		});
	});

	test('with no routers, the Routers tab is shown only to a chat that can write one, and says what a router is', () => {
		let created = 0;
		const withoutCreating = createPicker({ models: copilotModels });
		const tabsWithoutCreating = tabState(withoutCreating.popup).tabs;
		withoutCreating.dismiss();
		const result = createPicker({ models: copilotModels, onCreateModelRouter: () => created++ });
		const { tabs, active } = tabState(result.popup);
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Routers"]').click();
		const welcome = element(result.popup, '.chat-model-picker-welcome');
		const text = Array.from(welcome.querySelectorAll('.chat-model-picker-welcome-title, .chat-model-picker-welcome-message, .monaco-button'), part => part.textContent);
		element(welcome, '.monaco-button').click();
		assert.deepStrictEqual({ tabsWithoutCreating, tabs, active, text, created, visible: result.picker.isVisible }, {
			tabsWithoutCreating: ['Copilot'],
			tabs: ['Copilot', 'Routers'],
			active: 'Copilot',
			text: ['Routers', 'A router picks the model for a chat from routes you write.', 'Create a Router'],
			created: 1,
			visible: false,
		});
	});

	test('with Copilot Fusion, model routers are listed by name after it under a Fusion heading, then a row that customizes Fusion; no tab lists them, and pinning does not apply to them', () => {
		const daily = routerModel('Daily', 'First to build, Second for quick questions.');
		const review = routerModel('Review', 'A second opinion.');
		let created = 0;
		// A router in use opens the picker on Copilot's tab, and one pinned elsewhere stays among the routers.
		const result = createPicker({ models: [createFusionModel(), ...models, review, daily, ollamaModel], selectedModelId: daily.identifier, pinnedModelIds: [review.identifier], onCreateModelRouter: () => created++ });
		const rows = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row'));
		const copilot = {
			...tabState(result.popup),
			checked: rows.filter(row => row.getAttribute('aria-checked') === 'true').map(row => row.querySelector('.title')?.textContent),
		};
		// Review, pinned elsewhere, can still be unpinned, after which it offers neither, and stays where it is.
		const pinControl = (name: string) => result.popup.querySelector<HTMLElement>('[aria-label="Pin Model"], [aria-label="Unpin Model"]') ?? undefined;
		openDetails(result.popup, 'Daily');
		const dailyPin = pinControl('Daily')?.getAttribute('aria-label');
		reopen(result);
		openDetails(result.popup, 'Review');
		const reviewPin = pinControl('Review')?.getAttribute('aria-label');
		pinControl('Review')?.click();
		const routerPin = { daily: dailyPin, review: reviewPin, afterUnpin: pinControl('Review')?.getAttribute('aria-label'), unpins: [...result.unpins] };
		reopen(result);
		const customize = Array.from(result.popup.querySelectorAll<HTMLElement>('.chat-model-picker-tabbed .monaco-list-row')).find(row => row.querySelector('.title')?.textContent === 'Customize Copilot Fusion (Experimental)...');
		// It runs a command, so it is not announced as one of the choices around it.
		const customizeRole = customize?.getAttribute('role');
		customize?.click();
		const afterCustomize = { role: customizeRole, created, visible: result.picker.isVisible };
		reopen(result);
		element(result.popup, '[data-id="search"]').click();
		const input = result.popup.querySelector<HTMLInputElement>('input')!;
		input.value = 'Daily';
		input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		const found = Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row.action'), row => ({
			title: row.querySelector('.title')?.textContent,
			badge: row.querySelector('.action-item-badge')?.textContent,
		}));
		assert.deepStrictEqual({ copilot, routerPin, afterCustomize, found }, {
			copilot: {
				tabs: ['Copilot', 'Ollama'],
				active: 'Copilot',
				rows: ['--Fusion', copilotFusionName, 'Daily', 'Review', 'Customize Copilot Fusion (Experimental)...', '--', 'First', 'Fixed', 'Second'],
				checked: ['Daily'],
			},
			routerPin: { daily: undefined, review: 'Unpin Model', afterUnpin: undefined, unpins: [review.identifier] },
			afterCustomize: { role: 'menuitem', created: 1, visible: false },
			found: [{ title: 'Daily', badge: 'Routers' }],
		});
	});

	test('with Copilot Fusion, routers past the first two fold away behind More Routers, unless the one in use is among them', async () => {
		const routers = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(name => routerModel(name, `${name} routes.`));
		// Fusion's rows, which the popup always has room for, whatever follows them.
		const fusionRows = (popup: HTMLElement) => {
			const rows = listRows(popup);
			return rows.slice(0, rows.indexOf('Customize Copilot Fusion (Experimental)...') + 1);
		};
		const open = async (selectedModelId: string) => {
			const result = createPicker({ models: [createFusionModel(), ...models, ...routers], selectedModelId, onCreateModelRouter: () => { } });
			const toggle = element(result.popup, '.chat-model-picker-section-toggle');
			const opened = { rows: fusionRows(result.popup), expanded: toggle.getAttribute('aria-expanded'), label: toggle.getAttribute('aria-label') };
			toggle.click();
			await timeout(0);
			const toggled = fusionRows(result.popup);
			result.dismiss();
			return { ...opened, toggled };
		};
		const folded = ['--Fusion', copilotFusionName, 'Alpha', 'Bravo', 'More Routers', 'Customize Copilot Fusion (Experimental)...'];
		const unfolded = ['--Fusion', copilotFusionName, 'Alpha', 'Bravo', 'More Routers', 'Charlie', 'Delta', 'Customize Copilot Fusion (Experimental)...'];
		assert.deepStrictEqual({ usingAlpha: await open(routers[0].identifier), usingDelta: await open(routers[3].identifier) }, {
			usingAlpha: { rows: folded, expanded: 'false', label: 'More Routers, 2 more routers', toggled: unfolded },
			usingDelta: { rows: unfolded, expanded: 'true', label: 'More Routers, 2 more routers', toggled: folded },
		});
	});

	test('an open picker follows Copilot Fusion coming and going: its routers move between the Fusion section and a tab of their own', () => {
		const daily = routerModel('Daily', 'First to build.');
		const withFusion = [createFusionModel(), ...models, daily];
		const withAuto = [createAutoModel(), ...models, daily];
		const result = createPicker({ models: withFusion, onCreateModelRouter: () => { } });
		const underFusion = tabState(result.popup);
		result.picker.refresh(withAuto);
		const withoutFusion = tabState(result.popup);
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Routers"]').click();
		const routersTab = tabState(result.popup);
		result.picker.refresh(withFusion);
		assert.deepStrictEqual({ underFusion: underFusion.tabs, withoutFusion: withoutFusion.tabs, routersTab, backUnderFusion: tabState(result.popup) }, {
			underFusion: ['Copilot'],
			withoutFusion: ['Copilot', 'Routers'],
			routersTab: { tabs: ['Copilot', 'Routers'], active: 'Routers', rows: ['Daily', '--', 'New Router...'] },
			backUnderFusion: { tabs: ['Copilot'], active: 'Copilot', rows: ['--Fusion', copilotFusionName, 'Daily', 'Customize Copilot Fusion (Experimental)...', '--', 'First', 'Fixed', 'Second'] },
		});
	});

	test('the row the user moved to keeps focus when the open picker rebuilds for a router that arrives', () => {
		const routers = ['Alpha', 'Bravo', 'Charlie'].map(name => routerModel(name, `${name} routes.`));
		const fusion = createFusionModel();
		const result = createPicker({ models: [fusion, ...models, ...routers.slice(0, 2)], selectedModelId: fusion.identifier, onCreateModelRouter: () => { } });
		const focused = () => result.popup.querySelector('.monaco-list-row.focused .title')?.textContent;
		const list = element(result.popup, '.monaco-list');
		for (let i = 0; i < 2; i++) {
			list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
		}
		const beforeRefresh = focused();
		result.picker.refresh([fusion, ...models, ...routers]);
		const afterRefresh = focused();
		// A router that sorts first pushes the focused one past the first two, so its section stays open for it.
		result.picker.refresh([fusion, ...models, ...routers, routerModel('Aardvark', 'Aardvark routes.')]);
		const rows = listRows(result.popup);
		assert.deepStrictEqual({ beforeRefresh, afterRefresh, afterAardvark: focused(), unfolded: rows.slice(rows.indexOf('More Routers'), rows.indexOf('Bravo') + 1) }, {
			beforeRefresh: 'Bravo',
			afterRefresh: 'Bravo',
			afterAardvark: 'Bravo',
			unfolded: ['More Routers', 'Bravo'],
		});
	});

	test('a focused router keeps focus as Copilot Fusion comes and goes, on whichever tab now lists it', () => {
		const daily = routerModel('Daily', 'First to build.');
		const fusion = createFusionModel();
		const auto = createAutoModel();
		const result = createPicker({ models: [fusion, ...models, daily], selectedModelId: fusion.identifier, onCreateModelRouter: () => { } });
		const state = () => ({ active: tabState(result.popup).active, focused: result.popup.querySelector('.monaco-list-row.focused .title')?.textContent });
		element(result.popup, '.monaco-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
		const underFusion = state();
		result.picker.refresh([auto, ...models, daily]);
		const withoutFusion = state();
		result.picker.refresh([fusion, ...models, daily]);
		assert.deepStrictEqual({ underFusion, withoutFusion, backUnderFusion: state() }, {
			underFusion: { active: 'Copilot', focused: 'Daily' },
			withoutFusion: { active: 'Routers', focused: 'Daily' },
			backUnderFusion: { active: 'Copilot', focused: 'Daily' },
		});
	});

	test('a router\'s details left open while Copilot Fusion goes away return to a list with a Routers tab', () => {
		const daily = routerModel('Daily', 'First to build.');
		const result = createPicker({ models: [createFusionModel(), ...models, daily], onCreateModelRouter: () => { } });
		openDetails(result.popup, 'Daily');
		result.picker.refresh([createAutoModel(), ...models, daily]);
		element(result.popup, '[role="button"][aria-label^="Back to Models"]').click();
		assert.deepStrictEqual(tabState(result.popup).tabs, ['Copilot', 'Routers']);
	});

	test('an open picker folds routers that arrive past the first two, opens them when one is put in use, and keeps a section the user opened open across other refreshes', async () => {
		const routers = ['Alpha', 'Bravo', 'Charlie'].map(name => routerModel(name, `${name} routes.`));
		const fusionRows = (popup: HTMLElement) => {
			const rows = listRows(popup);
			return rows.slice(0, rows.indexOf('Customize Copilot Fusion (Experimental)...') + 1);
		};
		const result = createPicker({ models: [createFusionModel(), ...models, ...routers.slice(0, 2)], onCreateModelRouter: () => { } });
		result.picker.refresh([createFusionModel(), ...models, ...routers]);
		const arrived = fusionRows(result.popup);
		result.picker.setSelectedModel(routers[2].identifier);
		const putInUse = fusionRows(result.popup);
		result.picker.setSelectedModel(routers[0].identifier);
		const inUseShown = fusionRows(result.popup);
		element(result.popup, '.chat-model-picker-section-toggle').click();
		await timeout(0);
		result.picker.refresh([createFusionModel(), ...models, ...routers, model('Late')]);
		const folded = ['--Fusion', copilotFusionName, 'Alpha', 'Bravo', 'More Routers', 'Customize Copilot Fusion (Experimental)...'];
		const unfolded = ['--Fusion', copilotFusionName, 'Alpha', 'Bravo', 'More Routers', 'Charlie', 'Customize Copilot Fusion (Experimental)...'];
		assert.deepStrictEqual({ arrived, putInUse, inUseShown, openedThenRefreshed: fusionRows(result.popup) }, {
			arrived: folded,
			putInUse: unfolded,
			inUseShown: folded,
			openedThenRefreshed: unfolded,
		});
	});

	test('while comparing, a folded router chosen for the step stays in sight, and a router listed under Fusion offers no Pin', () => {
		const routers = ['Alpha', 'Bravo', 'Charlie'].map(name => routerModel(name, `${name} routes.`));
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', {
			title: 'Attempts', description: 'Select models.', summary: '1 Attempt', selectedModelIds: [routers[2].identifier],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: true, canFinish: true,
		});
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => { }, cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined), select: () => { },
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		// The chat itself has no Fusion; the models to compare do.
		const result = createPicker({ models: [createAutoModel(), ...models], comparisonModels: [createFusionModel(), ...models, ...routers], selectedModelId: models[0].identifier, comparison, onCreateModelRouter: () => { } });
		// The list scrolls to the chosen router, so the rows around it are what is rendered.
		const rows = listRows(result.popup);
		openDetails(result.popup, 'Charlie');
		const pin = result.popup.querySelector('[aria-label="Pin Model"], [aria-label="Unpin Model"]')?.getAttribute('aria-label');
		assert.deepStrictEqual({ rows: rows.slice(rows.indexOf('More Routers'), rows.indexOf('Charlie') + 1), pin }, {
			rows: ['More Routers', 'Charlie'],
			pin: undefined,
		});
	});

	test('with Copilot Fusion, a divider closes the Fusion section when models follow without a heading of their own', () => {
		const daily = routerModel('Daily', 'First to build.');
		// An agent that requires models lists them without a shortlist, so nothing heads them.
		const result = createPicker({ models: [createFusionModel(), ...models, daily], agentModelPreferences: { models: ['First', 'Second'], required: true } });
		assert.deepStrictEqual(listRows(result.popup), ['--Fusion', copilotFusionName, 'Daily', '--', 'First', 'Fixed', 'Second']);
	});

	test('with Copilot Fusion and no routers, only a chat that can write one is offered to customize Fusion', () => {
		const withoutCreating = createPicker({ models: [createFusionModel(), ...models] });
		const rowsWithoutCreating = tabState(withoutCreating.popup);
		withoutCreating.dismiss();
		const withCreating = createPicker({ models: [createFusionModel(), ...models], onCreateModelRouter: () => { } });
		assert.deepStrictEqual({ rowsWithoutCreating, rowsWithCreating: tabState(withCreating.popup) }, {
			rowsWithoutCreating: { tabs: ['Copilot'], active: 'Copilot', rows: [copilotFusionName, '--', 'First', 'Fixed', 'Second'] },
			rowsWithCreating: { tabs: ['Copilot'], active: 'Copilot', rows: ['--Fusion', copilotFusionName, 'Customize Copilot Fusion (Experimental)...', '--', 'First', 'Fixed', 'Second'] },
		});
	});

	test('Fusion\'s tiers controlled by a read-only schema cannot be changed, Max included', async () => {
		const fusion = createFusionModel();
		const max = createHydraFusionMaxModel();
		const result = createPicker({
			models: [{ ...fusion, metadata: { ...fusion.metadata, configurationSchema: { properties: { tier: { ...fusion.metadata.configurationSchema!.properties!.tier, readOnly: true } } } } }, createHydraFusionModel(), max, ...models],
		});
		openDetails(result.popup, copilotFusionName);
		const disabled = Array.from(result.popup.querySelectorAll('.tabbed-action-list-details [role="radio"]'), option => option.getAttribute('aria-disabled') === 'true');
		chooseOption(result.popup, 'Standard');
		await timeout(0);
		const saved = result.values.get(fusion.identifier);
		chooseOption(result.popup, 'Max');
		await timeout(0);
		assert.deepStrictEqual({ disabled, saved, selections: result.selections }, {
			disabled: [true, true, true], saved: undefined, selections: [],
		});
	});

	test('configuration readouts are visible for the current model and keyboard focus, not pointer-only focus', () => {
		const { popup } = createPicker({ models: models.slice(0, 2) });
		const widget = element(popup, '.chat-model-picker-widget');
		const current = element(popup, '[aria-label^="First Details"]');
		const other = element(popup, '[aria-label^="Second Details"]');
		const visibility = (button: HTMLElement) => dom.getWindow(button).getComputedStyle(button).visibility;
		const initial = { current: visibility(current), other: visibility(other) };
		other.closest('.monaco-list-row')!.classList.add('focused');
		const pointerFocus = visibility(other);
		widget.classList.add('keyboard-navigation');
		const keyboardFocus = visibility(other);
		widget.classList.remove('keyboard-navigation');
		assert.deepStrictEqual({ initial, pointerFocus, keyboardFocus, afterKeyboard: visibility(other) }, {
			initial: { current: 'visible', other: 'hidden' },
			pointerFocus: 'hidden',
			keyboardFocus: 'visible',
			afterKeyboard: 'hidden',
		});
	});

	test('all rows offer effective values as a configuration button without selecting the model', () => {
		const unknown = model('Unknown', false);
		const result = createPicker({
			models: [...models, {
				...unknown, metadata: { ...unknown.metadata, maxContextWindowTokens: undefined, maxInputTokens: 0, maxOutputTokens: 0 },
			}]
		});
		const rows = Array.from(result.popup.querySelectorAll('.chat-model-picker-model'), row => ({
			name: row.querySelector('.title')?.textContent,
			summary: row.querySelector('.action-label')?.textContent,
			details: row.querySelector('.action-label')?.getAttribute('aria-label'),
			infoIcon: !!row.querySelector('.action-list-item-toolbar .codicon-info'),
		}));
		openDetails(result.popup, 'Unknown');
		assert.deepStrictEqual({
			rows,
			selections: result.selections,
			information: result.popup.querySelector('.chat-model-card-description')?.textContent?.trim(),
			settings: result.popup.querySelectorAll('.tabbed-action-list-details [role="radiogroup"]').length,
			hoverPanels: result.popup.querySelectorAll('.chat-model-card-panel').length,
		}, {
			rows: [
				{ name: 'First', summary: 'Low · 32K', details: 'First Details, Low · 32K', infoIcon: false },
				{ name: 'Fixed', summary: '200K', details: 'Fixed Details, 200K', infoIcon: false },
				{ name: 'Second', summary: 'Low · 32K', details: 'Second Details, Low · 32K', infoIcon: false },
				{ name: 'Unknown', summary: 'Details', details: 'Unknown Details', infoIcon: false },
			],
			selections: [], information: 'Model information.', settings: 0, hoverPanels: 0,
		});
	});

	for (const [key, keyCode] of [['Enter', 13], [' ', 32]] as const) {
		test(`the configuration readout opens with ${key === ' ' ? 'Space' : key} and restores focus on Back`, async () => {
			const { popup, selections } = createPicker();
			const button = element(popup, '[role="button"][aria-label^="First Details"]');
			button.focus();
			button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			button.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
			button.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
			await timeout(0);
			const focusedControl = document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label');
			goBack(popup);
			assert.deepStrictEqual({
				focusedControl,
				restoredFocus: document.activeElement?.getAttribute('aria-label'),
				selections,
			}, { focusedControl: 'Effort Level', restoredFocus: 'First Details, Low · 32K', selections: [] });
		});
	}

	test('direct details retain the configuration warning and a working Back action', () => {
		const result = createPicker({ details: models[0].identifier, cacheWarm: true });
		const warning = result.popup.querySelector('.chat-model-picker-configuration-hint')?.textContent;
		element(result.popup, '[aria-label="Dismiss Hint"]').click();
		goBack(result.popup);
		assert.deepStrictEqual({
			warning, dismissed: result.hintDismissed, visible: result.picker.isVisible,
			details: !!result.popup.querySelector('.tabbed-action-list-details'), selections: result.selections,
		}, { warning: 'Changing options resets the prompt cache.', dismissed: true, visible: true, details: false, selections: [] });
	});

	for (const focusReadout of [false, true]) {
		test(`Back stays open when an unselected model's readout is hidden${focusReadout ? ' after keyboard entry' : ''}`, async () => {
			const { picker, popup, selections } = createPicker();
			const list = element(popup, '.monaco-list');
			if (focusReadout) {
				for (let i = 0; i < 2; i++) {
					list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
				}
				element(popup, '[aria-label^="Second Details"]').focus();
			}
			openDetails(popup, 'Second');
			element(popup, '[aria-label^="Second Details"]').style.visibility = 'hidden';
			const back = element(popup, '[role="button"][aria-label^="Back to Models"]');
			back.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
			back.click();
			await timeout(0);
			assert.deepStrictEqual({ visible: picker.isVisible, listFocused: document.activeElement === list, selections }, {
				visible: true, listFocused: true, selections: [],
			});
		});
	}

	test('the fixed details header combines icon-only Back, model name, and model actions', () => {
		const result = createPicker({ details: models[0].identifier });
		const header = element(result.popup, '.tabbed-action-list-details-header');
		const viewport = element(result.popup, '.tabbed-action-list-details-viewport');
		const back = element(header, '[role="button"][aria-label^="Back to Models"]');
		assert.deepStrictEqual({
			backText: back.textContent,
			backIcon: back.classList.contains('codicon-arrow-left'),
			iconAction: !!back.closest('.monaco-action-bar'),
			model: header.querySelector('.chat-model-card-name')?.textContent,
			pin: !!header.querySelector('[aria-label="Pin Model"]'),
			headerInViewport: viewport.contains(header),
			bodyHeadings: viewport.querySelectorAll('.chat-model-card-header').length,
		}, { backText: '', backIcon: true, iconAction: true, model: 'First', pin: true, headerInViewport: false, bodyHeadings: 0 });
	});

	for (const model of [models[0], models[1]]) {
		test(`${model.metadata.name} details omit redundant selection copy without selecting the model`, () => {
			const result = createPicker({ details: model.identifier });
			const card = element(result.popup, '.chat-model-card');
			assert.deepStrictEqual({
				currentModelCopy: card.textContent?.includes('Current model'),
				selectionHint: card.textContent?.includes('Changing options selects this model.'),
				groups: Array.from(card.querySelectorAll('[role="radiogroup"]'), group => group.getAttribute('aria-label')),
				selections: result.selections,
			}, { currentModelCopy: false, selectionHint: false, groups: ['Effort Level', 'Context'], selections: [] });
		});
	}

	test('Right Arrow opens a model\'s details on its configuration and Back returns to its row', async () => {
		const { picker, popup, selections } = createPicker();
		const list = element(popup, '.monaco-list');
		const detailsButton = element(popup, '[role="button"][aria-label^="First Details"]');
		const rowPopup = detailsButton.closest('.monaco-list-row')?.getAttribute('aria-haspopup');
		const right = new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true });
		list.dispatchEvent(right);
		const opened = {
			prevented: right.defaultPrevented,
			model: popup.querySelector('.tabbed-action-list-details .chat-model-card-name')?.textContent,
			focusedControl: document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label'),
		};
		goBack(popup);
		await timeout(0);
		assert.deepStrictEqual({
			hasPopup: { row: rowPopup, button: detailsButton.getAttribute('aria-haspopup') },
			opened,
			listFocused: document.activeElement === element(popup, '.monaco-list'),
			focusedRow: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
			visible: picker.isVisible,
			selections,
		}, {
			hasPopup: { row: 'dialog', button: 'dialog' },
			opened: { prevented: true, model: 'First', focusedControl: 'Effort Level' },
			listFocused: true,
			focusedRow: 'First',
			visible: true,
			selections: [],
		});
	});

	for (const direct of [false, true]) {
		test(`hovering Back preserves focus after ${direct ? 'direct' : 'configuration readout'} details entry`, () => {
			const result = createPicker({ details: direct ? models[0].identifier : undefined });
			if (!direct) {
				openDetails(result.popup, 'First');
			}
			const page = element(result.popup, '.tabbed-action-list-details');
			const back = element(page, '[role="button"][aria-label^="Back to Models"]');
			back.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			back.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			assert.deepStrictEqual({
				pageFocused: document.activeElement === page,
				focusedControl: document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label'),
				selections: result.selections,
			}, { pageFocused: direct, focusedControl: direct ? undefined : 'Effort Level', selections: [] });
		});
	}

	test('configuration stays visible beside a promotion without repeating the discount', () => {
		const base = model('Promo');
		const promotional = { ...base, metadata: { ...base.metadata, promo: { id: 'offer', discountPercent: 25, message: 'Temporary offer.' } } };
		const result = createPicker({ models: [promotional] });
		assert.deepStrictEqual({
			badge: result.popup.querySelector('.chat-model-picker-model .action-item-badge')?.textContent,
			summary: result.popup.querySelector('.chat-model-picker-model .action-label')?.textContent,
		}, { badge: '25% off', summary: 'Low · 32K' });
	});

	test('pinning and configuration refresh the page without moving focus into the hidden list', async () => {
		const result = createPicker();
		openDetails(result.popup, 'Second');
		const high = element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child');
		high.focus();
		high.click();
		await timeout(0);
		const settingFocused = document.activeElement?.getAttribute('role') === 'radio';
		const pin = element(result.popup, '.chat-model-card-header [aria-label="Pin Model"]');
		pin.focus();
		pin.click();
		await timeout(0);
		const pinFocused = document.activeElement?.getAttribute('aria-label');
		goBack(result.popup);
		await timeout(0);
		assert.deepStrictEqual({
			selections: result.selections, values: result.values.get(models[1].identifier), pins: result.pins,
			settingFocused, pinFocused, restoredFocus: document.activeElement?.getAttribute('aria-label'),
		}, {
			selections: [models[1].identifier], values: { effort: 'high' }, pins: [models[1].identifier],
			settingFocused: true, pinFocused: 'Unpin Model', restoredFocus: 'Second Details, High · 32K',
		});
	});

	test('leaving details prevents a late save from changing the selected model', async () => {
		const pending = new DeferredPromise<void>();
		const writes: string[] = [];
		const result = createPicker({
			access: {
				getModelConfiguration: () => ({}),
				getModelConfigurationActions: () => [],
				setModelConfiguration: async id => { writes.push(id); await pending.p; },
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		goBack(result.popup);
		result.picker.setSelectedModel(models[2].identifier);
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ writes, selections: result.selections, details: !!result.popup.querySelector('.tabbed-action-list-details') }, {
			writes: [models[1].identifier], selections: [], details: false,
		});
	});

	test('saves stay serialized across close and reopen', async () => {
		const pending = new DeferredPromise<void>();
		const writes: string[] = [];
		const result = createPicker({
			access: {
				getModelConfiguration: () => ({}),
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => {
					writes.push(String(values.effort));
					if (writes.length === 1) {
						await pending.p;
					}
				},
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		result.picker.hide();
		result.picker.showChat(result.anchor, result.context, models[1].identifier);
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		const before = [...writes];
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ before, writes, selections: result.selections }, {
			before: ['high'], writes: ['high', 'high'], selections: [models[1].identifier],
		});
	});

	test('live scoped values refresh Auto\'s Details and its readout', () => {
		const auto = model('auto');
		const result = createPicker({ models: [auto, ...models], details: auto.identifier });
		result.values.set(auto.identifier, { effort: 'high' });
		result.changed.fire([auto.identifier]);
		const tier = result.popup.querySelector('.tabbed-action-list-details [role="radio"][aria-checked="true"]')?.textContent;
		goBack(result.popup);
		assert.deepStrictEqual({
			tier,
			readout: element(result.popup, '[aria-label^="auto Details"]').textContent,
			visible: result.picker.isVisible, selections: result.selections,
		}, { tier: 'High', readout: 'High · 32K', visible: true, selections: [] });
	});

	test('cached details reread configuration and reset state after returning to the list', () => {
		const currentModel = models[0];
		const result = createPicker({ details: currentModel.identifier });
		const card = element(result.popup, '.chat-model-card');
		goBack(result.popup);

		const reopen = (configuration: IStringDictionary<unknown>) => {
			result.values.set(currentModel.identifier, configuration);
			result.changed.fire([currentModel.identifier]);
			const row = Array.from(result.popup.querySelectorAll('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === currentModel.metadata.name)!;
			const summary = row.querySelector('.action-label')?.textContent;
			openDetails(result.popup, currentModel.metadata.name);
			const state = {
				sameCard: element(result.popup, '.chat-model-card') === card,
				summary,
				selected: Array.from(card.querySelectorAll('[role="radio"][aria-checked="true"]'), option => option.textContent),
				reset: !!result.popup.querySelector('[aria-label="Reset to Default"]'),
			};
			goBack(result.popup);
			return state;
		};

		assert.deepStrictEqual({
			configured: reopen({ effort: 'high', context: 64000 }),
			defaults: reopen({}),
			selections: result.selections,
		}, {
			configured: { sameCard: true, summary: 'High · 64K', selected: ['High', '64K'], reset: true },
			defaults: { sameCard: true, summary: 'Low · 32K', selected: ['Low', '32K'], reset: false },
			selections: [],
		});
	});

	test('cached details reread scoped schema defaults before reopening', () => {
		const currentModel = models[0];
		const providerSchema = currentModel.metadata.configurationSchema!;
		let schema = providerSchema;
		const changed = disposables.add(new Emitter<readonly string[]>());
		const result = createPicker({
			details: currentModel.identifier,
			access: {
				getModelConfiguration: () => undefined,
				getModelConfigurationSchema: () => schema,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async () => { },
				onDidChange: changed.event,
			},
		});
		goBack(result.popup);
		schema = {
			properties: {
				effort: { ...providerSchema.properties!.effort, default: 'high' },
				context: { ...providerSchema.properties!.context, default: 64000 },
			},
		};
		changed.fire([currentModel.identifier]);
		openDetails(result.popup, currentModel.metadata.name);
		assert.deepStrictEqual({
			selected: Array.from(result.popup.querySelectorAll('.chat-model-card [role="radio"][aria-checked="true"]'), option => option.textContent),
			reset: !!result.popup.querySelector('[aria-label="Reset to Default"]'),
			providerDefaults: [providerSchema.properties!.effort.default, providerSchema.properties!.context.default],
			selections: result.selections,
		}, { selected: ['High', '64K'], reset: false, providerDefaults: ['low', 32000], selections: [] });
	});

	test('removing the inspected model returns to the remaining list', () => {
		const result = createPicker({ details: models[1].identifier });
		result.picker.refresh([models[0]]);
		assert.deepStrictEqual({
			visible: result.picker.isVisible, details: !!result.popup.querySelector('.tabbed-action-list-details'), selections: result.selections,
		}, { visible: true, details: false, selections: [] });
	});

	test('the mounted speed control follows the available variants', () => {
		const standard = model('test-model');
		const fast = model('test-model-fast');
		const ultrafast = model('test-model-ultrafast');
		const result = createPicker({ models: [standard, fast, ultrafast], details: standard.identifier });
		const speeds = () => Array.from(result.popup.querySelectorAll('[aria-label="Speed"] [role="radio"]'), radio => radio.textContent);

		assert.deepStrictEqual(speeds(), ['Standard', 'Fast', 'Ultrafast']);
		result.picker.refresh([standard, ultrafast]);
		assert.deepStrictEqual(speeds(), ['Standard', 'Ultrafast']);
		result.picker.refresh([standard, fast]);
		assert.deepStrictEqual(speeds(), ['Standard', 'Fast']);
	});

	test('removing a speed variant updates the mounted page instead of retaining an unavailable choice', () => {
		const standard = model('test-model');
		const fast = model('test-model-fast');
		const result = createPicker({ models: [standard, fast], details: fast.identifier });
		const card = element(result.popup, '.chat-model-card');
		const before = card.querySelectorAll('[aria-label="Speed"]').length;
		result.picker.refresh([fast]);
		assert.deepStrictEqual({
			before,
			sameCard: result.popup.querySelector('.chat-model-card') === card,
			speed: card.querySelectorAll('[aria-label="Speed"]').length,
			name: result.popup.querySelector('.chat-model-card-name')?.textContent,
		}, { before: 1, sameCard: true, speed: 0, name: fast.metadata.name });
	});

	test('pending writes retain their originating scope when the picker is reopened for another scope', async () => {
		const pending = new DeferredPromise<void>();
		const firstValues: IStringDictionary<unknown> = {};
		const secondValues: IStringDictionary<unknown> = {};
		const result = createPicker({
			access: {
				getModelConfiguration: () => firstValues,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => {
					await pending.p;
					Object.assign(firstValues, values);
				},
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		result.picker.hide();
		result.picker.showChat(result.anchor, {
			...result.context,
			configurationAccess: {
				getModelConfiguration: () => secondValues,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => { Object.assign(secondValues, values); },
			},
		}, models[1].identifier);
		element(result.popup, '.chat-model-card [aria-label="Context"] [role="radio"]:last-child').click();
		await timeout(0);
		const before = { first: { ...firstValues }, second: { ...secondValues } };
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ before, firstValues, secondValues, selections: result.selections }, {
			before: { first: {}, second: { context: 64000 } },
			firstValues: { effort: 'high' }, secondValues: { context: 64000 }, selections: [models[1].identifier],
		});
	});
});
