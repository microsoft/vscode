/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { AgentHostLanguageModelProvider } from '../../../../browser/agentSessions/agentHost/agentHostLanguageModelProvider.js';
import { usageInfoToChatUsage } from '../../../../browser/agentSessions/agentHost/stateToProgressAdapter.js';
import { ChatContextUsageWidget, isSameContextUsageData, resolveContextWindowInputTokens } from '../../../../browser/widgetHosts/viewPane/chatContextUsageWidget.js';
import { ChatContextUsageDetails, IChatContextUsageData } from '../../../../browser/widgetHosts/viewPane/chatContextUsageDetails.js';
import { IChatUsage } from '../../../../common/chatService/chatService.js';
import { ILanguageModelChatMetadata, ILanguageModelConfigurationSchema, ILanguageModelsService } from '../../../../common/languageModels.js';
import { IChatRequestModel, IChatResponseModel } from '../../../../common/model/chatModel.js';

const FULL_WINDOW = 1_000_000;
const DEFAULT_TIER = 200_000;

const schemaWithContextSize: ILanguageModelConfigurationSchema = {
	properties: {
		thinkingEffort: { enum: ['low', 'medium', 'high'], default: 'medium' },
		contextSize: { type: 'number', default: DEFAULT_TIER },
	}
};

// A model that exposes no context-size picker (e.g. no tiered pricing).
const schemaWithoutContextSize: ILanguageModelConfigurationSchema = {
	properties: {
		thinkingEffort: { enum: ['low', 'medium', 'high'], default: 'medium' },
	}
};

suite('resolveContextWindowInputTokens', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses an explicit configured contextSize over everything else', () => {
		assert.strictEqual(
			resolveContextWindowInputTokens({ contextSize: 500_000 }, schemaWithContextSize, FULL_WINDOW),
			500_000,
		);
	});

	test('falls back to the schema default tier when contextSize is absent (regression for #320393)', () => {
		// The exact bug: a resolved configuration missing `contextSize` must NOT
		// make the gauge jump to the model's full native window. It must match the
		// default tier the request uses.
		assert.strictEqual(
			resolveContextWindowInputTokens({ thinkingEffort: 'high' }, schemaWithContextSize, FULL_WINDOW),
			DEFAULT_TIER,
		);
		assert.strictEqual(
			resolveContextWindowInputTokens(undefined, schemaWithContextSize, FULL_WINDOW),
			DEFAULT_TIER,
		);
	});

	test('ignores a non-numeric configured contextSize and uses the schema default', () => {
		assert.strictEqual(
			resolveContextWindowInputTokens({ contextSize: 'big' }, schemaWithContextSize, FULL_WINDOW),
			DEFAULT_TIER,
		);
	});

	test('falls through to the full window when the schema has no contextSize default', () => {
		// Models without a context-size picker have no schema default, so default
		// and max are the same value and the full window is correct.
		assert.strictEqual(
			resolveContextWindowInputTokens({ thinkingEffort: 'high' }, schemaWithoutContextSize, FULL_WINDOW),
			FULL_WINDOW,
		);
		assert.strictEqual(
			resolveContextWindowInputTokens(undefined, undefined, FULL_WINDOW),
			FULL_WINDOW,
		);
	});

	test('returns undefined when neither a configured value, schema default, nor max window is available', () => {
		assert.strictEqual(resolveContextWindowInputTokens(undefined, undefined, undefined), undefined);
	});
});

suite('isSameContextUsageData', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const base: IChatContextUsageData = {
		usedTokens: 50_000,
		completionTokens: 4_000,
		totalContextWindow: 100_000,
		percentage: 50,
		outputBufferPercentage: 8,
		sessionCost: 2,
		promptTokenDetails: [{ category: 'files', label: 'a', percentageOfPrompt: 40 }],
	};

	test('treats fresh objects with identical fields as equal (avoids redundant popover repaints)', () => {
		assert.strictEqual(isSameContextUsageData(base, { ...base, promptTokenDetails: [{ ...base.promptTokenDetails![0] }] }), true);
	});

	test('detects changes in any displayed field, including the token-details breakdown', () => {
		assert.strictEqual(isSameContextUsageData(base, { ...base, percentage: 15 }), false);
		assert.strictEqual(isSameContextUsageData(base, { ...base, sessionCost: 3 }), false);
		assert.strictEqual(isSameContextUsageData(base, { ...base, promptTokenDetails: [{ category: 'files', label: 'a', percentageOfPrompt: 41 }] }), false);
	});

	test('handles undefined on either side', () => {
		assert.strictEqual(isSameContextUsageData(undefined, undefined), true);
		assert.strictEqual(isSameContextUsageData(base, undefined), false);
		assert.strictEqual(isSameContextUsageData(undefined, base), false);
	});
});

suite('ChatContextUsageWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const AUTO_MODEL = 'vendor:auto';
	const CONCRETE_MODEL = 'vendor:gpt';
	const DECLARED_WINDOW_MODEL = 'vendor:declared-window';
	const TIERED_WINDOW_MODEL = 'vendor:tiered-window';

	// Mirrors the Agent Host scenario where the synthetic "auto" model advertises
	// a zero-sized context window (it routes to a concrete model) while the
	// concrete model exposes a real window. See issue #321781.
	const models: Record<string, Partial<ILanguageModelChatMetadata>> = {
		[AUTO_MODEL]: { maxInputTokens: 0, maxOutputTokens: 0 },
		[CONCRETE_MODEL]: { maxInputTokens: 100_000, maxOutputTokens: 8_000 },
		[DECLARED_WINDOW_MODEL]: { maxInputTokens: 100_000, maxOutputTokens: 20_000, maxContextWindowTokens: 100_000 },
		[TIERED_WINDOW_MODEL]: {
			maxInputTokens: 100_000,
			maxOutputTokens: 20_000,
			maxContextWindowTokens: 100_000,
			configurationSchema: { properties: { contextSize: { type: 'number', default: 40_000 } } },
		},
	};

	function createLanguageModelsService(): ILanguageModelsService {
		return {
			onDidChangeLanguageModels: Event.None,
			lookupLanguageModel: (id: string) => models[id] as ILanguageModelChatMetadata | undefined,
			getModelConfiguration: (_id: string) => undefined,
		} as unknown as ILanguageModelsService;
	}

	function createWidget(instantiationService: IInstantiationService = {} as IInstantiationService, languageModelsService: ILanguageModelsService = createLanguageModelsService()): ChatContextUsageWidget {
		const hoverService = { ...NullHoverService };
		return store.add(new ChatContextUsageWidget(
			hoverService,
			instantiationService,
			languageModelsService,
			new MockContextKeyService(),
			store.add(new InMemoryStorageService()),
			new TestConfigurationService(),
		));
	}

	function createWidgetWithData(languageModelsService?: ILanguageModelsService): { widget: ChatContextUsageWidget; getData: () => IChatContextUsageData | undefined } {
		let currentData: IObservable<IChatContextUsageData | undefined> | undefined;
		const details = {
			domNode: document.createElement('div'),
			setChatWidget: () => { },
			dispose: () => { },
		} as unknown as ChatContextUsageDetails;
		const widget = createWidget({
			createInstance: (_ctor: unknown, _chatWidget: unknown, data: IObservable<IChatContextUsageData | undefined>) => {
				currentData = data;
				return details;
			},
		} as unknown as IInstantiationService, languageModelsService);
		return { widget, getData: () => currentData?.get() };
	}

	function createRequest(modelId: string, usage: IChatUsage | undefined, onDidChange: Event<void> = Event.None, sessionCost: () => number = () => 0): IChatRequestModel {
		const session = { get sessionCost() { return sessionCost(); } } as IChatRequestModel['session'];
		const response = { usage, onDidChange, session } as unknown as IChatResponseModel;
		return { modelId, response, session } as unknown as IChatRequestModel;
	}

	function usage(actualModelId?: string): IChatUsage {
		return { kind: 'usage', promptTokens: 50_000, completionTokens: 4_000, actualModelId };
	}

	test('unchanged usage does not mutate the DOM on streamed response updates', () => {
		const widget = createWidget();
		const changed = store.add(new Emitter<void>());
		widget.update(createRequest(CONCRETE_MODEL, usage(), changed.event));
		const observer = new mainWindow.MutationObserver(() => { });
		store.add(toDisposable(() => observer.disconnect()));
		observer.observe(widget.domNode, { attributes: true, childList: true, characterData: true, subtree: true });

		for (let i = 0; i < 40; i++) {
			changed.fire();
		}
		const unchangedMutations = observer.takeRecords().length;
		widget.update(createRequest(CONCRETE_MODEL, { kind: 'usage', promptTokens: 80_000, completionTokens: 10_000 }));

		assert.deepStrictEqual({
			unchangedMutations,
			label: widget.domNode.querySelector('.percentage-label')?.textContent,
			ariaLabel: widget.domNode.getAttribute('aria-label'),
			warning: widget.domNode.classList.contains('warning'),
			visible: widget.isVisible.get(),
		}, {
			unchangedMutations: 0,
			label: '83%',
			ariaLabel: 'Context window usage: 83%',
			warning: true,
			visible: true,
		});
	});

	test('stays hidden when the session has a cost but no context usage', () => {
		const { widget } = createWidgetWithData();
		widget.update(createRequest(CONCRETE_MODEL, undefined, Event.None, () => 0.6));
		widget.updateSessionCost(0.6);
		assert.deepStrictEqual({ visible: widget.isVisible.get(), detailsShown: widget.showDetails() }, { visible: false, detailsShown: false });
	});

	test('uses reported Copilot context usage instead of cumulative turn consumption', () => {
		const { widget, getData } = createWidgetWithData();
		const reported = usageInfoToChatUsage({ inputTokens: 70_000, outputTokens: 10_000 }, undefined, { currentTokens: 25_000, tokenLimit: 100_000, messagesLength: 3 });
		widget.update(createRequest(CONCRETE_MODEL, reported));
		widget.showDetails();
		assert.deepStrictEqual({
			used: getData()?.usedTokens,
			limit: getData()?.totalContextWindow,
			label: widget.domNode.querySelector('.percentage-label')?.textContent,
		}, { used: 25_000, limit: 100_000, label: '25%' });
	});

	test('does not replace context usage with consumption-only token totals', () => {
		const { widget, getData } = createWidgetWithData();
		widget.update(createRequest(CONCRETE_MODEL, usageInfoToChatUsage({ inputTokens: 50_000, outputTokens: 4_000 })));
		// Open the details so `getData()` reads the widget's data; otherwise both
		// captures below are undefined and the comparison cannot detect a replacement.
		widget.showDetails();
		const previousData = getData();
		widget.update(createRequest(CONCRETE_MODEL, usageInfoToChatUsage({
			_meta: { turnTokenTotals: [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }] },
		})));
		assert.deepStrictEqual(getData(), previousData);
		assert.strictEqual(widget.isVisible.get(), true);

		const emptyWidget = createWidget();
		emptyWidget.update(createRequest(CONCRETE_MODEL, usageInfoToChatUsage({
			_meta: { turnTokenTotals: [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }] },
		})));
		assert.strictEqual(emptyWidget.isVisible.get(), false);
	});

	test('clears cached context usage when the chat session changes', () => {
		const { widget, getData } = createWidgetWithData();
		const sessionA = { sessionResource: URI.file('/session-a'), get sessionCost() { return 0.5; } } as unknown as IChatRequestModel['session'];
		const sessionB = { sessionResource: URI.file('/session-b'), get sessionCost() { return 0.6; } } as unknown as IChatRequestModel['session'];
		const requestFor = (session: IChatRequestModel['session'], usage: IChatUsage | undefined): IChatRequestModel => ({
			modelId: CONCRETE_MODEL,
			response: { usage, onDidChange: Event.None, session } as unknown as IChatResponseModel,
			session,
		} as unknown as IChatRequestModel);

		widget.update(requestFor(sessionA, usageInfoToChatUsage({ inputTokens: 50_000, outputTokens: 4_000 })));
		widget.showDetails();
		assert.ok(getData(), 'expected cached data after the first session reports usage');

		// Switch to another session whose latest response has only consumption totals.
		widget.update(requestFor(sessionB, usageInfoToChatUsage({
			_meta: { turnTokenTotals: [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }] },
		})));
		assert.strictEqual(getData(), undefined, 'expected the previous session\'s data to be cleared');
		assert.strictEqual(widget.isVisible.get(), false);
	});

	test('refreshes the cached session cost when a response reports only subagent credits', () => {
		const { widget, getData } = createWidgetWithData();
		let cost = 0.5;
		const changed = store.add(new Emitter<void>());
		const session = { get sessionCost() { return cost; } } as unknown as IChatRequestModel['session'];
		const response = {
			usage: usageInfoToChatUsage({ inputTokens: 50_000, outputTokens: 4_000 }),
			onDidChange: changed.event,
			session,
		} as unknown as IChatResponseModel;
		widget.update({ modelId: CONCRETE_MODEL, response, session } as unknown as IChatRequestModel);
		widget.showDetails();
		assert.strictEqual(getData()?.sessionCost, 0.5);

		// The latest response reports only subagent credits — no new context counters.
		cost = 0.9;
		(response as unknown as { usage: IChatUsage | undefined }).usage = usageInfoToChatUsage({
			_meta: { turnTokenTotals: [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }] },
		});
		changed.fire();

		assert.strictEqual(getData()?.sessionCost, 0.9, 'expected the cached cost to refresh');
		assert.strictEqual(getData()?.usedTokens, 54_000, 'expected the previous context counters to be retained');
	});

	for (const { name, limits } of [
		{ name: 'only a total context window', limits: { maxContextWindow: 108_000 } },
		{ name: 'a total context window and output limit', limits: { maxContextWindow: 108_000, maxOutputTokens: 8_000 } },
		{ name: 'separate input and output limits', limits: { maxPromptTokens: 100_000, maxOutputTokens: 8_000 } },
	]) {
		test(`renders BYOK usage without a Copilot catalogue when the host reports ${name}`, async () => {
			const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilotcli', 'agent-host-copilotcli'));
			provider.updateModels([{ provider: 'copilotcli', id: 'custom/model', name: 'Custom Model', ...limits }]);
			const [model] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			const { widget, getData } = createWidgetWithData(upcastPartial<ILanguageModelsService>({
				lookupLanguageModel: id => id === model.identifier ? model.metadata : undefined,
				getModelConfiguration: () => undefined,
			}));

			widget.setSelectedModel(model.identifier);
			widget.update(createRequest(model.identifier, usageInfoToChatUsage({ inputTokens: 50_000, outputTokens: 4_000 })));

			assert.deepStrictEqual({
				visible: widget.isVisible.get(),
				detailsShown: widget.showDetails(),
				usedTokens: getData()?.usedTokens,
				totalContextWindow: getData()?.totalContextWindow,
				percentage: widget.domNode.querySelector('.percentage-label')?.textContent,
				ariaLabel: widget.domNode.getAttribute('aria-label'),
			}, {
				visible: true,
				detailsShown: true,
				usedTokens: 54_000,
				totalContextWindow: 108_000,
				percentage: '50%',
				ariaLabel: 'Context window usage: 50%',
			});
		});
	}

	test('uses the selected model context window for usage, output reserve, and accessible labels', () => {
		const { widget, getData } = createWidgetWithData();
		widget.update(createRequest(CONCRETE_MODEL, { kind: 'usage', promptTokens: 80_000, completionTokens: 10_000 }));
		widget.setSelectedModel(DECLARED_WINDOW_MODEL);
		widget.showDetails();

		assert.deepStrictEqual({
			data: getData(),
			label: widget.domNode.querySelector('.percentage-label')?.textContent,
			ariaLabel: widget.domNode.getAttribute('aria-label'),
			error: widget.domNode.classList.contains('error'),
		}, {
			data: {
				usedTokens: 90_000,
				completionTokens: 10_000,
				totalContextWindow: 100_000,
				percentage: 90,
				outputBufferPercentage: 10,
				promptTokenDetails: undefined,
				sessionCost: 0,
			},
			label: '90%',
			ariaLabel: 'Context window usage: 90%',
			error: true,
		});
	});

	test('respects configured and default input tiers without exceeding a declared context window', () => {
		const results = [
			{ modelId: TIERED_WINDOW_MODEL, contextSize: undefined },
			{ modelId: TIERED_WINDOW_MODEL, contextSize: 40_000 },
			{ modelId: TIERED_WINDOW_MODEL, contextSize: 100_000 },
			{ modelId: TIERED_WINDOW_MODEL, contextSize: 150_000 },
			{ modelId: CONCRETE_MODEL, contextSize: 40_000 },
		].map(({ modelId, contextSize }) => {
			const { widget, getData } = createWidgetWithData();
			widget.setModelConfigurationResolver(() => contextSize === undefined ? undefined : { contextSize }, Event.None);
			widget.update(createRequest(modelId, usage()));
			widget.showDetails();
			return getData()?.totalContextWindow;
		});

		assert.deepStrictEqual(results, [60_000, 60_000, 100_000, 100_000, 48_000]);
	});

	test('falls back to the actual model window when "auto" is selected (regression for #321781)', () => {
		const widget = createWidget();
		// User has "auto" selected; "auto" has no window of its own but the
		// response reports the concrete model that actually served the request.
		widget.setSelectedModel(AUTO_MODEL);
		widget.update(createRequest(AUTO_MODEL, usage(CONCRETE_MODEL)));

		assert.strictEqual(widget.isVisible.get(), true);
		// 54,000 used / (100,000 + 8,000) window === 50%, proving the concrete
		// model's window was used as the denominator rather than "auto"'s zero.
		assert.strictEqual(widget.domNode.querySelector('.percentage-label')?.textContent, '50%');
	});

	test('stays hidden for "auto" when there is no actual model to fall back to', () => {
		const widget = createWidget();
		widget.setSelectedModel(AUTO_MODEL);
		widget.update(createRequest(AUTO_MODEL, usage(undefined)));

		assert.strictEqual(widget.isVisible.get(), false);
	});

	test('uses the selected concrete model window directly', () => {
		const widget = createWidget();
		widget.setSelectedModel(CONCRETE_MODEL);
		widget.update(createRequest(CONCRETE_MODEL, usage(undefined)));

		assert.strictEqual(widget.isVisible.get(), true);
		assert.strictEqual(widget.domNode.querySelector('.percentage-label')?.textContent, '50%');
	});

	test('resolves session cost again when response data changes', () => {
		const responseChange = store.add(new Emitter<void>());
		const { widget, getData } = createWidgetWithData();
		let sessionCost = 2;

		widget.update(createRequest(CONCRETE_MODEL, usage(), responseChange.event, () => sessionCost));
		assert.strictEqual(widget.showDetails(), true);
		assert.strictEqual(getData()?.sessionCost, 2);

		sessionCost = 7;
		responseChange.fire();

		assert.strictEqual(getData()?.sessionCost, 7);
	});

	test('refreshes session cost without changing displayed token usage', () => {
		const { widget, getData } = createWidgetWithData();

		widget.update(createRequest(CONCRETE_MODEL, usage(), Event.None, () => 2));
		assert.strictEqual(widget.showDetails(), true);
		const before = getData();

		widget.updateSessionCost(7);

		assert.deepStrictEqual(getData(), { ...before, sessionCost: 7 });
	});

});
