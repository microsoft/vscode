/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { StringReplacement } from '../../../../../editor/common/core/edits/stringEdit.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { DefaultEndOfLine } from '../../../../../editor/common/model.js';
import { createTextBuffer } from '../../../../../editor/common/model/textModel.js';
import { computeStringDiffWithMetadata } from '../../../../../editor/common/services/editorWebWorker.js';
import { linesDiffComputers } from '../../../../../editor/common/diff/linesDiffComputers.js';
import { ModelService } from '../../../../../editor/common/services/modelService.js';
import { EditSources, EditSuggestionId, TextModelEditSource } from '../../../../../editor/common/textModelEditSource.js';
import { ProviderId } from '../../../../../editor/common/languages.js';
import { TestLifecycleService } from '../../../../test/common/workbenchTestServices.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IUserAttentionService } from '../../../../services/userAttention/common/userAttentionService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { AnnotatedDocuments, UriVisibilityProvider } from '../../browser/helpers/annotatedDocuments.js';
import { DiffService } from '../../browser/helpers/documentWithAnnotatedEdits.js';
import { StringEditWithReason } from '../../browser/helpers/observableWorkspace.js';
import { IAiEditTelemetryService, IDocumentAuthorship } from '../../browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import { EditSourceTrackingImpl } from '../../browser/telemetry/editSourceTrackingImpl.js';
import { AgentHostEditAttributionDeferredError, AgentHostEditAttributionUnknownOutcomeError, IAgentHostEditMarkerService, IExternalEditCorrelation, IExternalEditCorrelationResolution } from '../../browser/telemetry/agentHostEditMarkerService.js';
import { IScmRepoAdapter, ScmAdapter } from '../../browser/telemetry/scmAdapter.js';
import { IRandomService } from '../../browser/randomService.js';
import { MutableObservableWorkspace } from './editTelemetry.test.js';

suite('Edit Source Tracking Windows', () => {
	// @vscode/diff (behind the 'advanced' diff algorithm) is loaded with a dynamic import() of a node_modules URL,
	// which is real I/O, not a microtask. Load it before the tests run on fake timers, which would otherwise
	// advance virtual time while it loads. Remove once npm packages can be imported statically:
	// https://github.com/microsoft/vscode/issues/349469
	suiteSetup(() => linesDiffComputers.preloadPackage());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('flushes and recreates the long-term tracker on hash and branch changes', () => runWithFakedTimers({}, async () => {
		const context = setup();
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('alpha'), 'beta', chatEdit('request-2')));
		await timeout(1500);
		context.branch.set('feature', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.details.map(event => ({
			trigger: event.trigger,
			requestId: event.requestId,
			modifiedCount: event.modifiedCount,
			deltaModifiedCount: event.deltaModifiedCount,
		})), [
			{ trigger: 'hashChange', requestId: 'request-1', modifiedCount: 5, deltaModifiedCount: 5 },
			{ trigger: 'branchChange', requestId: 'request-2', modifiedCount: 3, deltaModifiedCount: 3 },
		]);

		context.disposables.dispose();
	}));

	test('flushes the long-term tracker when the document closes', () => runWithFakedTimers({}, async () => {
		const context = setup();
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		context.document.dispose();
		await timeout(0);

		assert.deepStrictEqual(context.details.map(event => ({
			trigger: event.trigger,
			requestId: event.requestId,
		})), [{ trigger: 'closed', requestId: 'request-1' }]);

		context.disposables.dispose();
	}));

	test('flushes and recreates the long-term tracker after ten hours', () => runWithFakedTimers({}, async () => {
		const context = setup();
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		await timeout(10 * 60 * 60 * 1000);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('alpha'), 'beta', chatEdit('request-2')));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.details.map(event => ({
			trigger: event.trigger,
			requestId: event.requestId,
		})), [
			{ trigger: '10hours', requestId: 'request-1' },
			{ trigger: 'hashChange', requestId: 'request-2' },
		]);

		context.disposables.dispose();
	}));

	test('emits only the top thirty long-term sources by retained count', () => runWithFakedTimers({}, async () => {
		const context = setup();
		await timeout(10);

		for (let i = 1; i <= 31; i++) {
			context.document.applyEdit(StringEditWithReason.replace(
				OffsetRange.emptyAt(context.document.value.get().value.length),
				'x'.repeat(i),
				EditSources.unknown({ name: `source-${i}` }),
			));
		}
		await timeout(10);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			count: context.details.length,
			first: context.details[0].sourceKey,
			last: context.details.at(-1)?.sourceKey,
			containsSmallest: context.details.some(event => event.sourceKey === 'source:unknown-name:source-1'),
		}, {
			count: 30,
			first: 'source:unknown-name:source-31',
			last: 'source:unknown-name:source-2',
			containsSmallest: false,
		});

		context.disposables.dispose();
	}));

	test('Chat.applyEdits reports generated and retained characters by Auto tier', () => runWithFakedTimers({}, async () => {
		const context = setup();
		try {
			await timeout(10);
			const edits = [
				{ text: 'aaaaaa', autoTier: 'efficiency' },
				{ text: 'bbb', autoTier: 'efficiency' },
				{ text: 'ccccc', autoTier: 'balance' },
				{ text: 'dddd', autoTier: 'intelligence' },
				{ text: 'ee', autoTier: 'fast' },
				{ text: 'fff', autoTier: undefined },
				{ text: 'hh', autoTier: undefined, modelId: 'copilot/gpt-5' },
			];
			for (const [index, edit] of edits.entries()) {
				context.document.applyEdit(StringEditWithReason.replace(
					OffsetRange.emptyAt(context.document.value.get().value.length),
					edit.text,
					EditSources.chatApplyEdits({
						modelId: edit.modelId ?? 'copilot/auto',
						autoTier: edit.autoTier,
						sessionId: 'session',
						requestId: `request-${index}`,
						languageId: 'typescript',
						mode: 'agent',
						extensionId: { extensionId: 'github.copilot-chat', version: '1.0.0' },
						codeBlockSuggestionId: undefined,
					}),
				));
				await timeout(1500);
			}
			for (const text of ['aaa', 'ccccc']) {
				context.document.applyEdit(StringEditWithReason.replace(context.document.findRange(text), '', EditSources.cursor({ kind: 'type' })));
				await timeout(10);
			}
			context.document.dispose();
			await timeout(10);

			assert.deepStrictEqual(context.allDetails.filter(event => event.mode === 'longterm' && event.sourceKey.startsWith('source:Chat.applyEdits')).map(event => ({
				sourceKey: event.sourceKey,
				sourceKeyCleaned: event.sourceKeyCleaned,
				modelId: event.modelId,
				autoTier: event.autoTier,
				modifiedCount: event.modifiedCount,
				deltaModifiedCount: event.deltaModifiedCount,
				totalModifiedCount: event.totalModifiedCount,
			})), [
				{ autoTier: 'efficiency', modifiedCount: 6, deltaModifiedCount: 9 },
				{ autoTier: 'balance', modifiedCount: 0, deltaModifiedCount: 5 },
				{ autoTier: 'intelligence', modifiedCount: 4, deltaModifiedCount: 4 },
				{ autoTier: 'fast', modifiedCount: 2, deltaModifiedCount: 2 },
				{ autoTier: undefined, modifiedCount: 3, deltaModifiedCount: 3 },
				{ autoTier: undefined, modifiedCount: 2, deltaModifiedCount: 2, modelId: 'copilot|gpt-5' },
			].map(entry => ({
				...entry,
				modelId: entry.modelId ?? 'copilot|auto',
				sourceKey: `source:Chat.applyEdits-$modelId:${entry.modelId ?? 'copilot|auto'}${entry.autoTier ? `-$autoTier:${entry.autoTier}` : ''}-$extensionId:github.copilot-chat-$extensionVersion:1.0.0`,
				sourceKeyCleaned: 'source:Chat.applyEdits',
				totalModifiedCount: 17,
			})));
		} finally {
			context.disposables.dispose();
		}
	}));

	test('Chat.applyEdits reports HydraFusion models as separate rows after applying the source cap', () => runWithFakedTimers({}, async () => {
		const context = setup();
		try {
			await timeout(10);
			const models = Array.from({ length: 16 }, (_, index) => `model-${index}`);
			const fusionModels = ['hydrafusion', 'hydrafusion-max'];
			let index = 0;
			for (const modelId of models) {
				for (const fusionModel of fusionModels) {
					context.document.applyEdit(StringEditWithReason.replace(
						OffsetRange.emptyAt(context.document.value.get().value.length),
						'x',
						EditSources.chatApplyEdits({
							modelId,
							fusionModel,
							sessionId: 'session',
							requestId: `request-${index++}`,
							languageId: 'typescript',
							mode: 'agent',
							extensionId: undefined,
							codeBlockSuggestionId: undefined,
							origin: 'agentHost',
							harness: 'copilotcli',
						}),
					));
					await timeout(1500);
				}
			}
			context.document.dispose();
			await timeout(10);

			const rows = context.allDetails.filter(event => event.mode === 'longterm' && event.sourceKey.startsWith('source:Chat.applyEdits'));
			assert.deepStrictEqual({
				count: rows.length,
				sample: rows.filter(event => event.modelId === 'model-0').map(event => ({
					sourceKey: event.sourceKey,
					sourceKeyCleaned: event.sourceKeyCleaned,
					fusionModel: event.fusionModel,
				})).sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
			}, {
				count: models.length * fusionModels.length,
				sample: fusionModels.map(fusionModel => ({
					sourceKey: `source:Chat.applyEdits-$modelId:model-0-$fusionModel:${fusionModel}-$harness:copilotcli-$origin:agentHost`,
					sourceKeyCleaned: 'source:Chat.applyEdits-$harness:copilotcli-$origin:agentHost',
					fusionModel,
				})),
			});
		} finally {
			context.disposables.dispose();
		}
	}));

	test('starts after first visibility and keeps only the long-term tracker while hidden', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', false);
		const context = setup(visible);
		await timeout(10);

		assert.strictEqual(context.impl.docsState.get().size, 0);

		visible.set(true, undefined);
		const visibleState = context.impl.docsState.get().get(context.document);
		if (!visibleState) {
			throw new Error('Expected visible document state');
		}
		assert.ok(visibleState.longtermTracker.get());
		const firstWindowedTracker = visibleState.windowedTracker.get();
		assert.ok(firstWindowedTracker);
		assert.ok(visibleState.windowedFocusTracker.get());

		visible.set(false, undefined);
		const hiddenState = context.impl.docsState.get().get(context.document);
		if (!hiddenState) {
			throw new Error('Expected hidden document state');
		}
		assert.ok(hiddenState.longtermTracker.get());
		assert.strictEqual(hiddenState.windowedTracker.get(), undefined);
		assert.strictEqual(hiddenState.windowedFocusTracker.get(), undefined);

		visible.set(true, undefined);
		const visibleAgainState = context.impl.docsState.get().get(context.document);
		if (!visibleAgainState) {
			throw new Error('Expected visible document state after reopening');
		}
		assert.ok(visibleAgainState.windowedTracker.get());
		assert.notStrictEqual(visibleAgainState.windowedTracker.get(), firstWindowedTracker);

		context.disposables.dispose();
	}));

	test('fans out Agent Host reload attribution to both focus windows', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', true);
		const correlation = new TestExternalEditCorrelation();
		let prepareCount = 0;
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => correlation,
			prepareFlush: async () => {
				prepareCount++;
				return undefined;
			},
		};
		const context = setup(visible, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		correlation.resolve(EditSources.agentHostChatApplyEdits({
			modelId: 'gpt-5',
			sessionId: 'session-1',
			requestId: 'turn-1',
			harness: 'copilotcli',
		}));
		visible.set(false, undefined);
		await timeout(10);

		const focusDetails = context.allDetails.filter(event => event.mode !== 'longterm');
		const focusStats = context.allStats.filter(event => event.mode !== 'longterm');
		assert.deepStrictEqual({
			details: focusDetails.map(event => ({
				mode: event.mode,
				sourceKey: event.sourceKey,
				sourceKeyCleaned: event.sourceKeyCleaned,
				origin: event.origin,
				provider: event.provider,
				modelId: event.modelId,
				conversationId: event.conversationId,
				requestId: event.requestId,
				modifiedCount: event.modifiedCount,
				deltaModifiedCount: event.deltaModifiedCount,
				totalModifiedCount: event.totalModifiedCount,
			})).sort((a, b) => a.mode.localeCompare(b.mode)),
			stats: focusStats.map(event => ({
				mode: event.mode,
				otherAIModifiedCount: event.otherAIModifiedCount,
				agentHostModifiedCount: event.agentHostModifiedCount,
				externalModifiedCount: event.externalModifiedCount,
				totalModifiedCharacters: event.totalModifiedCharacters,
			})).sort((a, b) => a.mode.localeCompare(b.mode)),
			statsUuids: new Set(focusDetails.map(event => event.statsUuid)).size,
			prepareCount,
		}, {
			details: [
				{
					mode: '10minFocusWindow',
					sourceKey: 'source:Chat.applyEdits-$modelId:gpt-5-$harness:copilotcli-$origin:agentHost',
					sourceKeyCleaned: 'source:Chat.applyEdits-$harness:copilotcli-$origin:agentHost',
					origin: 'agentHost',
					provider: 'copilotcli',
					modelId: 'gpt-5',
					conversationId: 'session-1',
					requestId: 'turn-1',
					modifiedCount: 8,
					deltaModifiedCount: 8,
					totalModifiedCount: 8,
				},
				{
					mode: '20minFocusWindow',
					sourceKey: 'source:Chat.applyEdits-$modelId:gpt-5-$harness:copilotcli-$origin:agentHost',
					sourceKeyCleaned: 'source:Chat.applyEdits-$harness:copilotcli-$origin:agentHost',
					origin: 'agentHost',
					provider: 'copilotcli',
					modelId: 'gpt-5',
					conversationId: 'session-1',
					requestId: 'turn-1',
					modifiedCount: 8,
					deltaModifiedCount: 8,
					totalModifiedCount: 8,
				},
			],
			stats: [
				{
					mode: '10minFocusWindow',
					otherAIModifiedCount: 0,
					agentHostModifiedCount: 8,
					externalModifiedCount: 0,
					totalModifiedCharacters: 8,
				},
				{
					mode: '20minFocusWindow',
					otherAIModifiedCount: 0,
					agentHostModifiedCount: 8,
					externalModifiedCount: 0,
					totalModifiedCharacters: 8,
				},
			],
			statsUuids: 2,
			prepareCount: 0,
		});

		context.disposables.dispose();
	}));

	const revisionScenarios: { name: string; revisions: readonly string[]; inserted: number; retained: number; gap?: number; userEdit?: boolean }[] = [
		...[500, 1500].flatMap(gap => [false, true].map(userEdit => ({
			name: `full replacement, ${gap}ms gap, unrelated user edit=${userEdit}`,
			revisions: ['A'.repeat(100), 'B'.repeat(100)], inserted: 200, retained: 100, gap, userEdit,
		}))),
		{ name: 'three revisions', revisions: ['A'.repeat(100), 'B'.repeat(100), 'C'.repeat(100)], inserted: 300, retained: 100 },
		{ name: 'partial replacement', revisions: ['A'.repeat(100), 'A'.repeat(50) + 'B'.repeat(50)], inserted: 150, retained: 100 },
		{ name: 'shorter replacement', revisions: ['A'.repeat(100), 'B'.repeat(40)], inserted: 140, retained: 40 },
		{ name: 'disjoint insertion', revisions: ['A'.repeat(100), 'A'.repeat(100) + 'B'.repeat(100)], inserted: 200, retained: 200 },
		{ name: 'deletion', revisions: ['A'.repeat(100), ''], inserted: 100, retained: 0 },
		{ name: 'no-op', revisions: ['A'.repeat(100), 'A'.repeat(100)], inserted: 100, retained: 100 },
		{ name: 'return to earlier text', revisions: ['A'.repeat(100), 'B'.repeat(100), 'A'.repeat(100)], inserted: 300, retained: 100 },
		{ name: 'unobserved intermediate revision', revisions: ['B'.repeat(100)], inserted: 100, retained: 100 },
	];
	for (const scenario of revisionScenarios) {
		test(`counts each observed revision in both focus windows: ${scenario.name}`, () => runWithFakedTimers({}, async () => {
			const visible = observableValue('visible', true);
			const correlation = new TestExternalEditCorrelation();
			correlation.resolve(EditSources.agentHostChatApplyEdits({
				modelId: 'gpt-5', sessionId: 'session-1', requestId: 'turn-1', harness: 'copilotcli',
			}));
			const context = setup(visible, {
				createCorrelation: () => correlation,
				prepareFlush: async () => undefined,
			}, false, 'original\nsecond');
			try {
				await timeout(10);
				const userEdit = scenario.userEdit ?? false;
				for (const [index, revision] of scenario.revisions.entries()) {
					const before = context.document.value.get().value;
					context.document.applyEdit(diskReloadEdit(before, revision + before.slice(before.indexOf('\n'))));
					await timeout(scenario.gap ?? 10);
					if (index === 0 && userEdit) {
						const text = context.document.value.get().value;
						context.document.applyEdit(StringEditWithReason.replace(
							OffsetRange.emptyAt(text.indexOf('\n') + 1), 'U', EditSources.cursor({ kind: 'type' }),
						));
						await timeout(10);
					}
				}
				context.fireFocusTimer(10 * 60 * 1000);
				context.fireFocusTimer(20 * 60 * 1000);
				await timeout(10);

				assert.deepStrictEqual({
					details: context.allDetails.map(event => ({
						mode: event.mode,
						source: event.origin === 'agentHost' ? 'agent' : 'user',
						inserted: event.deltaModifiedCount,
						retained: event.modifiedCount,
						total: event.totalModifiedCount,
					})).sort((a, b) => `${a.mode}:${a.source}`.localeCompare(`${b.mode}:${b.source}`)),
					stats: context.allStats.map(event => ({
						mode: event.mode, agent: event.agentHostModifiedCount,
						external: event.externalModifiedCount, total: event.totalModifiedCharacters,
					})).sort((a, b) => a.mode.localeCompare(b.mode)),
				}, {
					details: ['10minFocusWindow', '20minFocusWindow'].flatMap(mode => [
						{ mode, source: 'agent', inserted: scenario.inserted, retained: scenario.retained, total: scenario.retained + (userEdit ? 1 : 0) },
						...(userEdit ? [{ mode, source: 'user', inserted: 1, retained: 1, total: scenario.retained + 1 }] : []),
					]),
					stats: ['10minFocusWindow', '20minFocusWindow'].map(mode => ({
						mode, agent: scenario.retained, external: 0, total: scenario.retained + (userEdit ? 1 : 0),
					})),
				});
			} finally {
				context.disposables.dispose();
				await timeout(10);
			}
		}));
	}

	test('emits fully overwritten focus sources with their original model and chat', () => runWithFakedTimers({}, async () => {
		const sources = ['first', 'second'].map(id => EditSources.agentHostChatApplyEdits({
			modelId: `model-${id}`, sessionId: `session-${id}`, agentSessionId: `owner-${id}`,
			chatSessionId: `chat-${id}`, requestId: `turn-${id}`, harness: 'copilotcli',
		}));
		const correlation: IExternalEditCorrelation = {
			onDidSuppress: Event.None,
			onDidInvalidate: Event.None,
			register: (_before, after) => after.startsWith('A') ? 'first' : 'second',
			isSuppressed: () => true,
			getResolution: id => ({ id, source: sources[id === 'first' ? 0 : 1] }),
			release: () => { },
		};
		const context = setup(undefined, {
			createCorrelation: () => correlation,
			prepareFlush: async () => undefined,
		});
		try {
			await timeout(10);
			context.document.applyEdit(diskReloadEdit('hello', 'A'.repeat(100)));
			await timeout(10);
			context.document.applyEdit(diskReloadEdit('A'.repeat(100), 'B'.repeat(100)));
			await timeout(10);
			context.fireFocusTimer(10 * 60 * 1000);
			context.fireFocusTimer(20 * 60 * 1000);
			await timeout(10);
			assert.deepStrictEqual(context.allDetails.map(event => ({
				mode: event.mode, model: event.modelId, chat: event.chatSessionId,
				inserted: event.deltaModifiedCount, retained: event.modifiedCount,
			})).sort((a, b) => `${a.mode}:${a.model}`.localeCompare(`${b.mode}:${b.model}`)), ['10minFocusWindow', '20minFocusWindow'].flatMap(mode => [
				{ mode, model: 'model-first', chat: 'chat-first', inserted: 100, retained: 0 },
				{ mode, model: 'model-second', chat: 'chat-second', inserted: 100, retained: 100 },
			]));
		} finally {
			context.disposables.dispose();
			await timeout(10);
		}
	}));

	test('resets the ten-minute denominator without resetting the twenty-minute window', () => runWithFakedTimers({}, async () => {
		const correlation = new TestExternalEditCorrelation();
		correlation.resolve(EditSources.agentHostChatApplyEdits({
			modelId: 'gpt-5', sessionId: 'session-1', requestId: 'turn-1', harness: 'copilotcli',
		}));
		const context = setup(undefined, {
			createCorrelation: () => correlation,
			prepareFlush: async () => undefined,
		});
		try {
			await timeout(10);
			context.document.applyEdit(diskReloadEdit('hello', 'A'.repeat(100)));
			await timeout(10);
			context.fireFocusTimer(10 * 60 * 1000);
			await timeout(10);
			context.document.applyEdit(diskReloadEdit('A'.repeat(100), 'B'.repeat(100)));
			await timeout(10);
			context.fireFocusTimer(10 * 60 * 1000);
			context.fireFocusTimer(20 * 60 * 1000);
			await timeout(10);
			assert.deepStrictEqual(context.allDetails.map(event => ({
				mode: event.mode, inserted: event.deltaModifiedCount, retained: event.modifiedCount,
			})), [
				{ mode: '10minFocusWindow', inserted: 100, retained: 100 },
				{ mode: '10minFocusWindow', inserted: 100, retained: 100 },
				{ mode: '20minFocusWindow', inserted: 200, retained: 100 },
			]);
		} finally {
			context.disposables.dispose();
			await timeout(10);
		}
	}));

	for (const scenario of ['separated hunks', 'user revert', 'later disjoint edits'] as const) {
		test(`counts only changed characters in both focus windows: ${scenario}`, () => runWithFakedTimers({}, async () => {
			const visible = observableValue('visible', true);
			const correlation = new TestExternalEditCorrelation();
			const initial = Array.from({ length: 120 }, (_, i) => `const value${i + 1} = "old";`).join('\n');
			const context = setup(visible, {
				createCorrelation: () => correlation,
				prepareFlush: async () => undefined,
			}, false, initial);
			try {
				await timeout(10);
				const userText = '// user note\n';
				context.document.applyEdit(StringEditWithReason.replace(
					OffsetRange.emptyAt(initial.indexOf('const value50')),
					userText,
					EditSources.cursor({ kind: 'type' }),
				));
				await timeout(10);

				const before = context.document.value.get().value;
				const after = before
					.replace('value10 = "old"', `value10 = "${'A'.repeat(100)}"`)
					.replace('value100 = "old"', `value100 = "${'Z'.repeat(100)}"`);
				context.document.applyEdit(diskReloadEdit(before, after));
				await timeout(10);
				correlation.resolve(EditSources.agentHostChatApplyEdits({
					modelId: 'gpt-5', sessionId: 'session-1', requestId: 'turn-1', harness: 'copilotcli',
				}));

				if (scenario === 'user revert') {
					context.document.applyEdit(StringEditWithReason.replace(
						context.document.findRange('A'.repeat(100)), 'old', EditSources.cursor({ kind: 'type' }),
					));
				} else if (scenario === 'later disjoint edits') {
					const next = after
						.replace('value30 = "old"', `value30 = "${'B'.repeat(100)}"`)
						.replace('value85 = "old"', `value85 = "${'Y'.repeat(100)}"`);
					context.document.applyEdit(diskReloadEdit(after, next));
				}
				await timeout(10);
				visible.set(false, undefined);
				await timeout(10);

				const inserted = scenario === 'later disjoint edits' ? 400 : 200;
				const retained = scenario === 'user revert' ? 100 : inserted;
				const userRetained = userText.length + (scenario === 'user revert' ? 3 : 0);
				assert.deepStrictEqual({
					details: context.allDetails.filter(event => event.mode !== 'longterm').map(event => ({
						mode: event.mode,
						source: event.sourceKey.startsWith('source:Chat.applyEdits') ? 'agent' : 'user',
						inserted: event.deltaModifiedCount,
						retained: event.modifiedCount,
					})).sort((a, b) => `${a.mode}:${a.source}`.localeCompare(`${b.mode}:${b.source}`)),
					stats: context.allStats.filter(event => event.mode !== 'longterm').map(event => ({
						mode: event.mode,
						agent: event.agentHostModifiedCount,
						external: event.externalModifiedCount,
						total: event.totalModifiedCharacters,
					})).sort((a, b) => a.mode.localeCompare(b.mode)),
				}, {
					details: ['10minFocusWindow', '20minFocusWindow'].flatMap(mode => [
						{ mode, source: 'agent', inserted, retained },
						{ mode, source: 'user', inserted: userRetained, retained: userRetained },
					]),
					stats: ['10minFocusWindow', '20minFocusWindow'].map(mode => ({
						mode, agent: retained, external: 0, total: retained + userRetained,
					})),
				});
			} finally {
				context.disposables.dispose();
			}
		}));
	}

	test('preserves user attribution between suppressed longterm reload hunks', () => runWithFakedTimers({}, async () => {
		const correlation = new TestExternalEditCorrelation();
		const committedTotals: number[] = [];
		const context = setup(undefined, {
			createCorrelation: () => correlation,
			prepareFlush: async () => ({
				flushToken: 'flush-1',
				agentModifiedCount: 6,
				commit: async total => { committedTotals.push(total); },
			}),
		}, false, 'aaa\nmiddle\nzzz');
		try {
			await timeout(10);
			context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(4), '// user\n', EditSources.cursor({ kind: 'type' })));
			await timeout(10);
			const before = context.document.value.get().value;
			context.document.applyEdit(diskReloadEdit(before, before.replace('aaa', 'AAA').replace('zzz', 'ZZZ')));
			await timeout(10);
			correlation.resolve(EditSources.agentHostChatApplyEdits({
				modelId: 'gpt-5', sessionId: 'session-1', requestId: 'turn-1', harness: 'copilotcli',
			}));
			context.headHash.set('hash-2', undefined);
			await timeout(10);

			assert.deepStrictEqual({
				details: context.details.map(event => ({
					source: event.sourceKey,
					inserted: event.deltaModifiedCount,
					retained: event.modifiedCount,
					total: event.totalModifiedCount,
				})),
				stats: context.stats.map(event => ({
					agent: event.agentHostModifiedCount,
					external: event.externalModifiedCount,
					total: event.totalModifiedCharacters,
				})),
				committedTotals,
			}, {
				details: [{ source: 'source:cursor-kind:type', inserted: 8, retained: 8, total: 14 }],
				stats: [{ agent: 6, external: 0, total: 14 }],
				committedTotals: [14],
			});
		} finally {
			context.disposables.dispose();
		}
	}));

	for (const isCoarse of [false, true]) {
		test(`reports coarse diff usage in both focus windows and resets the counter (${isCoarse})`, () => runWithFakedTimers({}, async () => {
			const visible = observableValue('visible', true);
			const correlation = new TestExternalEditCorrelation();
			correlation.resolve(EditSources.agentHostChatApplyEdits({
				modelId: 'model', sessionId: 'session', requestId: 'turn', harness: 'copilotcli',
			}));
			const context = setup(visible, {
				createCorrelation: () => correlation,
				prepareFlush: async () => undefined,
			}, false, 'aaa\nmiddle\nzzz', async (before, after) => ({
				...await computeStringDiffWithMetadata(before, after, { maxComputationTimeMs: 500 }, 'advanced'),
				isCoarse,
			}));
			try {
				await timeout(10);
				context.document.applyEdit(diskReloadEdit('aaa\nmiddle\nzzz', 'AAA\nmiddle\nZZZ'));
				await timeout(10);
				context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(4), 'user', EditSources.cursor({ kind: 'type' })));
				await timeout(10);
				visible.set(false, undefined);
				await timeout(10);
				const details = context.allDetails.filter(e => e.mode !== 'longterm').map(e => e.coarseDiffCount);
				const stats = context.allStats.filter(e => e.mode !== 'longterm').map(e => e.coarseDiffCount);
				visible.set(true, undefined);
				context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(8), 'later', EditSources.cursor({ kind: 'type' })));
				await timeout(10);
				visible.set(false, undefined);
				await timeout(10);

				assert.deepStrictEqual({
					details, stats,
					nextStats: context.allStats.filter(e => e.mode !== 'longterm').slice(2).map(e => e.coarseDiffCount),
				}, {
					details: Array(4).fill(isCoarse ? 1 : 0),
					stats: Array(2).fill(isCoarse ? 1 : 0),
					nextStats: [0, 0],
				});
			} finally {
				context.disposables.dispose();
				await timeout(10);
			}
		}));
	}

	for (const hostCount of [undefined, 0, 2]) {
		test(`combines longterm coarse counts without treating older hosts as precise (${hostCount})`, () => runWithFakedTimers({}, async () => {
			const context = setup(undefined, {
				createCorrelation: () => new TestExternalEditCorrelation(),
				prepareFlush: async () => ({
					flushToken: 'flush', agentModifiedCount: 3, coarseDiffCount: hostCount,
					commit: async () => { },
				}),
			}, false, 'hello', async (before, after) => ({
				...await computeStringDiffWithMetadata(before, after, { maxComputationTimeMs: 500 }, 'advanced'),
				isCoarse: true,
			}));
			try {
				await timeout(10);
				context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(0), 'user', EditSources.cursor({ kind: 'type' })));
				await timeout(10);
				context.document.applyEdit(diskReloadEdit('userhello', 'userworld'));
				await timeout(10);
				context.headHash.set('next', undefined);
				await timeout(10);
				assert.deepStrictEqual({
					details: context.allDetails.filter(e => e.mode === 'longterm').map(e => e.coarseDiffCount),
					stats: context.stats.map(e => e.coarseDiffCount),
				}, {
					details: [hostCount === undefined ? undefined : hostCount + 1, hostCount === undefined ? undefined : hostCount + 1],
					stats: [hostCount === undefined ? undefined : hostCount + 1],
				});
			} finally {
				context.disposables.dispose();
				await timeout(10);
			}
		}));
	}

	for (const boundary of ['hidden', 'closed', 'hash', 'branch', '10hours', '10minFocusWindow', '20minFocusWindow'] as const) {
		test(`drains pending reload and user edits at the ${boundary} boundary without including later edits`, () => runWithFakedTimers({}, async () => {
			const visible = observableValue('visible', true);
			const diffStarted = new DeferredPromise<void>();
			const releaseDiff = new DeferredPromise<void>();
			let firstDiff = true;
			const correlation = new TestExternalEditCorrelation();
			correlation.resolve(EditSources.agentHostChatApplyEdits({
				modelId: 'gpt-5', sessionId: 'session-1', requestId: 'turn-1', harness: 'copilotcli',
			}));
			const context = setup(visible, {
				createCorrelation: () => correlation,
				prepareFlush: async () => ({
					flushToken: 'flush-boundary',
					agentModifiedCount: 6,
					commit: async () => { },
				}),
			}, false, 'aaa\nmiddle\nzzz', async (original, modified) => {
				if (firstDiff) {
					firstDiff = false;
					diffStarted.complete();
					await releaseDiff.p;
				}
				return computeStringDiffWithMetadata(original, modified, { maxComputationTimeMs: 500 }, 'advanced');
			});
			try {
				await timeout(10);
				context.document.applyEdit(diskReloadEdit('aaa\nmiddle\nzzz', 'AAA\nmiddle\nZZZ'));
				await diffStarted.p;
				context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(4), 'U1', EditSources.cursor({ kind: 'type' })));

				if (boundary === 'hidden') {
					visible.set(false, undefined);
				} else if (boundary === 'closed') {
					context.document.dispose();
				} else if (boundary === 'hash') {
					context.headHash.set('hash-2', undefined);
				} else if (boundary === 'branch') {
					context.branch.set('feature', undefined);
				} else if (boundary === '10hours') {
					await timeout(10 * 60 * 60 * 1000);
				} else {
					context.fireFocusTimer(boundary === '10minFocusWindow' ? 10 * 60 * 1000 : 20 * 60 * 1000);
				}
				if (boundary !== 'closed') {
					if (boundary === 'hidden') {
						visible.set(true, undefined);
					}
					context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(6), 'LATER', EditSources.cursor({ kind: 'type' })));
				}
				releaseDiff.complete();
				await timeout(10);

				const modes = boundary === 'hash' || boundary === 'branch' || boundary === '10hours'
					? ['longterm']
					: boundary === 'closed'
						? ['10minFocusWindow', '20minFocusWindow', 'longterm']
						: boundary === 'hidden'
							? ['10minFocusWindow', '20minFocusWindow']
							: [boundary];
				const relevantDetails = () => context.allDetails.filter(event => modes.includes(event.mode));
				const outgoing = relevantDetails().map(event => ({
					mode: event.mode,
					source: event.sourceKey.startsWith('source:Chat.applyEdits') ? 'agent' : 'user',
					inserted: event.deltaModifiedCount,
					retained: event.modifiedCount,
				})).sort((a, b) => `${a.mode}:${a.source}`.localeCompare(`${b.mode}:${b.source}`));
				const expectedOutgoing = modes.flatMap(mode => [
					...(mode === 'longterm' ? [] : [{ mode, source: 'agent', inserted: 6, retained: 6 }]),
					{ mode, source: 'user', inserted: 2, retained: 2 },
				]);

				const previousCount = relevantDetails().length;
				if (boundary !== 'closed') {
					if (modes[0] === 'longterm') {
						context.headHash.set('hash-3', undefined);
					} else {
						visible.set(false, undefined);
					}
					await timeout(10);
				}
				const next = relevantDetails().slice(previousCount).map(event => ({
					mode: event.mode,
					source: event.sourceKey,
					inserted: event.deltaModifiedCount,
					retained: event.modifiedCount,
				})).sort((a, b) => a.mode.localeCompare(b.mode));
				assert.deepStrictEqual({ outgoing, next }, {
					outgoing: expectedOutgoing,
					next: boundary === 'closed' ? [] : modes.map(mode => ({
						mode, source: 'source:cursor-kind:type', inserted: 5, retained: 5,
					})),
				});
			} finally {
				releaseDiff.complete();
				context.disposables.dispose();
				await timeout(10);
			}
		}));
	}

	test('drains a late Agent Host marker before focus-window emission', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', true);
		const correlation = new TestExternalEditCorrelation(true);
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => correlation,
			prepareFlush: async () => undefined,
		};
		const context = setup(visible, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		visible.set(false, undefined);
		await timeout(10);
		assert.strictEqual(context.allDetails.length, 0);

		correlation.resolve(EditSources.agentHostChatApplyEdits({
			modelId: undefined,
			sessionId: 'session-1',
			requestId: 'turn-late',
			harness: 'claude',
		}));
		correlation.completeDrain();
		await timeout(10);

		assert.deepStrictEqual(context.allDetails.map(event => ({
			mode: event.mode,
			provider: event.provider,
			requestId: event.requestId,
		})).sort((a, b) => a.mode.localeCompare(b.mode)), [
			{ mode: '10minFocusWindow', provider: 'claude', requestId: 'turn-late' },
			{ mode: '20minFocusWindow', provider: 'claude', requestId: 'turn-late' },
		]);

		context.disposables.dispose();
	}));

	test('caps known chat scopes and preserves legacy unknown-chat grouping in both focus windows', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', true);
		const sources = new Map<string, TextModelEditSource>();
		const correlation: IExternalEditCorrelation = {
			onDidSuppress: Event.None,
			onDidInvalidate: Event.None,
			register: (_before, after) => after,
			isSuppressed: id => sources.has(id),
			getResolution: id => sources.has(id) ? { id, source: sources.get(id) } : undefined,
			release: () => { },
		};
		const context = setup(visible, {
			createCorrelation: () => correlation,
			prepareFlush: async () => undefined,
		});
		await timeout(10);
		const chatSessionIds = [...Array.from({ length: 12 }, (_, i) => `hashed-chat-${i + 1}`), undefined, undefined];
		let content = 'hello';
		for (const [index, chatSessionId] of chatSessionIds.entries()) {
			const newText = 'x'.repeat(index + 1);
			content += newText;
			sources.set(content, EditSources.agentHostChatApplyEdits({
				modelId: 'model',
				sessionId: chatSessionId !== undefined ? 'session-1' : `session-${index}`,
				chatSessionId,
				agentSessionId: chatSessionId !== undefined ? 'owner-session' : undefined,
				requestId: `turn-${index}`,
				harness: 'copilotcli',
			}));
			context.document.applyEdit(StringEditWithReason.replace(
				OffsetRange.emptyAt(context.document.value.get().value.length),
				newText,
				EditSources.reloadFromDisk(),
			));
			await timeout(1500);
		}
		visible.set(false, undefined);
		await timeout(10);

		const project = (mode: string) => context.allDetails
			.filter(event => event.mode === mode)
			.sort((a, b) => a.modifiedCount - b.modifiedCount)
			.map(event => ({
				sourceKey: event.sourceKey,
				conversationId: event.conversationId,
				chatSessionId: event.chatSessionId,
				agentSessionId: event.agentSessionId,
				hasChatSessionId: Object.hasOwn(event, 'chatSessionId'),
				modifiedCount: event.modifiedCount,
				deltaModifiedCount: event.deltaModifiedCount,
			}));
		// The legacy group retains 13 + 14 characters, so the top ten exclude the three smallest known chats.
		const expected = chatSessionIds.slice(3, -1).map((chatSessionId, index) => ({
			sourceKey: 'source:Chat.applyEdits-$modelId:model-$harness:copilotcli-$origin:agentHost',
			conversationId: chatSessionId !== undefined ? 'session-1' : 'session-12',
			chatSessionId,
			agentSessionId: chatSessionId !== undefined ? 'owner-session' : undefined,
			hasChatSessionId: chatSessionId !== undefined,
			modifiedCount: chatSessionId !== undefined ? index + 4 : 27,
			deltaModifiedCount: chatSessionId !== undefined ? index + 4 : 27,
		}));
		assert.deepStrictEqual({
			short: project('10minFocusWindow'),
			long: project('20minFocusWindow'),
		}, { short: expected, long: expected });
		context.disposables.dispose();
	}));

	test('falls back to external attribution after the focus correlation drain times out', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', true);
		const correlation = new TestExternalEditCorrelation(true);
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => correlation,
			prepareFlush: async () => undefined,
		};
		const context = setup(visible, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		visible.set(false, undefined);
		await timeout(1_001);

		assert.deepStrictEqual({
			details: context.allDetails.map(event => ({
				mode: event.mode,
				sourceKey: event.sourceKey,
				modifiedCount: event.modifiedCount,
				totalModifiedCount: event.totalModifiedCount,
			})).sort((a, b) => a.mode.localeCompare(b.mode)),
			stats: context.allStats.map(event => ({
				mode: event.mode,
				agentHostModifiedCount: event.agentHostModifiedCount,
				externalModifiedCount: event.externalModifiedCount,
				totalModifiedCharacters: event.totalModifiedCharacters,
			})).sort((a, b) => a.mode.localeCompare(b.mode)),
		}, {
			details: [
				{ mode: '10minFocusWindow', sourceKey: 'source:reloadFromDisk', modifiedCount: 8, totalModifiedCount: 8 },
				{ mode: '20minFocusWindow', sourceKey: 'source:reloadFromDisk', modifiedCount: 8, totalModifiedCount: 8 },
			],
			stats: [
				{ mode: '10minFocusWindow', agentHostModifiedCount: 0, externalModifiedCount: 8, totalModifiedCharacters: 8 },
				{ mode: '20minFocusWindow', agentHostModifiedCount: 0, externalModifiedCount: 8, totalModifiedCharacters: 8 },
			],
		});

		context.disposables.dispose();
	}));

	test('separates known owners with no chat provenance in both focus windows', () => runWithFakedTimers({}, async () => {
		const visible = observableValue('visible', true);
		const sources = new Map<string, TextModelEditSource>();
		const correlation: IExternalEditCorrelation = {
			onDidSuppress: Event.None,
			onDidInvalidate: Event.None,
			register: (_before, after) => after,
			isSuppressed: id => sources.has(id),
			getResolution: id => sources.has(id) ? { id, source: sources.get(id) } : undefined,
			release: () => { },
		};
		const context = setup(visible, { createCorrelation: () => correlation, prepareFlush: async () => undefined });
		await timeout(10);
		let content = 'hello';
		for (const [index, agentSessionId] of ['owner-one', 'owner-two'].entries()) {
			const newText = 'x'.repeat(index + 1);
			content += newText;
			sources.set(content, EditSources.agentHostChatApplyEdits({
				modelId: 'model', sessionId: 'same-legacy-value', agentSessionId, requestId: 'same-request', harness: 'copilotcli',
			}));
			context.document.applyEdit(StringEditWithReason.replace(
				OffsetRange.emptyAt(context.document.value.get().value.length), newText, EditSources.reloadFromDisk(),
			));
			await timeout(1500);
		}
		visible.set(false, undefined);
		await timeout(10);
		const project = (mode: string) => context.allDetails.filter(event => event.mode === mode)
			.sort((a, b) => a.modifiedCount - b.modifiedCount)
			.map(event => ({ agentSessionId: event.agentSessionId, chatSessionId: event.chatSessionId, modifiedCount: event.modifiedCount, deltaModifiedCount: event.deltaModifiedCount }));
		const expected = [
			{ agentSessionId: 'owner-one', chatSessionId: undefined, modifiedCount: 1, deltaModifiedCount: 1 },
			{ agentSessionId: 'owner-two', chatSessionId: undefined, modifiedCount: 2, deltaModifiedCount: 2 },
		];
		assert.deepStrictEqual({ short: project('10minFocusWindow'), long: project('20minFocusWindow') }, { short: expected, long: expected });
		context.disposables.dispose();
	}));

	test('coordinates long-term totals with Agent Host attribution', () => runWithFakedTimers({}, async () => {
		const commits: number[] = [];
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => false,
				release: () => { },
			}),
			prepareFlush: async (_resource, trigger, statsUuid, isDirty) => isDirty || trigger !== 'hashChange' ? undefined : ({
				flushToken: 'flush-1',
				agentModifiedCount: 3,
				commit: async totalModifiedCount => {
					assert.strictEqual(statsUuid, 'stats-2');
					commits.push(totalModifiedCount);
				},
			}),
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			details: context.details.map(event => ({
				statsUuid: event.statsUuid,
				modifiedCount: event.modifiedCount,
				totalModifiedCount: event.totalModifiedCount,
			})),
			stats: context.stats.map(event => ({
				statsUuid: event.statsUuid,
				otherAIModifiedCount: event.otherAIModifiedCount,
				agentHostModifiedCount: event.agentHostModifiedCount,
				totalModifiedCharacters: event.totalModifiedCharacters,
			})),
			commits,
		}, {
			details: [{
				statsUuid: 'stats-2',
				modifiedCount: 5,
				totalModifiedCount: 8,
			}],
			stats: [{
				statsUuid: 'stats-2',
				otherAIModifiedCount: 5,
				agentHostModifiedCount: 3,
				totalModifiedCharacters: 8,
			}],
			commits: [8],
		});

		context.disposables.dispose();
	}));

	test('recomputes workbench totals after a late Agent marker', () => runWithFakedTimers({}, async () => {
		const onDidSuppress = new Emitter<string>();
		const prepareStarted = new DeferredPromise<void>();
		const continuePrepare = new DeferredPromise<void>();
		let suppressed = false;
		const committedTotals: number[] = [];
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: onDidSuppress.event,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => suppressed,
				release: () => { },
			}),
			prepareFlush: async (_resource, trigger) => {
				if (trigger !== 'hashChange') {
					return undefined;
				}
				prepareStarted.complete();
				await continuePrepare.p;
				return {
					flushToken: 'flush-1',
					agentModifiedCount: 3,
					commit: async totalModifiedCount => {
						committedTotals.push(totalModifiedCount);
					},
				};
			},
		};
		const context = setup(undefined, markerService);
		context.disposables.add(onDidSuppress);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await prepareStarted.p;
		suppressed = true;
		onDidSuppress.fire('observation');
		continuePrepare.complete();
		await timeout(10);

		assert.deepStrictEqual({
			committedTotals,
			stats: context.stats.map(event => ({
				otherAIModifiedCount: event.otherAIModifiedCount,
				agentHostModifiedCount: event.agentHostModifiedCount,
				externalModifiedCount: event.externalModifiedCount,
				totalModifiedCharacters: event.totalModifiedCharacters,
			})),
		}, {
			committedTotals: [3],
			stats: [{
				otherAIModifiedCount: 0,
				agentHostModifiedCount: 3,
				externalModifiedCount: 0,
				totalModifiedCharacters: 3,
			}],
		});

		context.disposables.dispose();
	}));

	test('defers Agent Host attribution while the model is dirty', () => runWithFakedTimers({}, async () => {
		const dirtyStates: boolean[] = [];
		let coverageGapTakeCount = 0;
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => false,
				release: () => { },
			}),
			prepareFlush: async (_resource, trigger, _statsUuid, isDirty) => {
				if (trigger === 'hashChange') {
					dirtyStates.push(isDirty);
				}
				return undefined;
			},
			takeCoverageGap: () => {
				coverageGapTakeCount++;
				return { editCount: 1, insertedCount: 42 };
			},
		};
		const context = setup(undefined, markerService, true);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			dirtyStates,
			coverageGapTakeCount,
			details: context.details.map(event => ({
				modifiedCount: event.modifiedCount,
				totalModifiedCount: event.totalModifiedCount,
			})),
		}, {
			dirtyStates: [true],
			coverageGapTakeCount: 0,
			details: [{
				modifiedCount: 5,
				totalModifiedCount: 5,
			}],
		});

		context.disposables.dispose();
	}));

	test('does not fall back matched Agent edits while the model is dirty', () => runWithFakedTimers({}, async () => {
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => true,
				release: () => { },
			}),
			prepareFlush: async () => undefined,
		};
		const context = setup(undefined, markerService, true);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			detailCount: context.details.length,
			statsCount: context.stats.length,
		}, {
			detailCount: 0,
			statsCount: 0,
		});

		context.disposables.dispose();
	}));

	test('keeps unmatched reloads as standard external telemetry', () => runWithFakedTimers({}, async () => {
		let observation = 0;
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => `observation-${++observation}`,
				isSuppressed: () => false,
				release: () => { },
			}),
			prepareFlush: async () => undefined,
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('alpha'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			sourceKeys: context.details.map(event => event.sourceKey).sort(),
			hasInternalObservationKey: context.details.some(event => event.sourceKey.startsWith('external-observation:')),
		}, {
			sourceKeys: ['source:Chat.applyEdits', 'source:reloadFromDisk'],
			hasInternalObservationKey: false,
		});

		context.disposables.dispose();
	}));

	test('reports who wrote the retained characters when the long-term window closes', () => runWithFakedTimers({}, async () => {
		const context = setup(undefined, undefined, false, 'one two');
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('one'), 'ONE', chatEdit('request-1')));
		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('two'), 'TWO', EditSources.reloadFromDisk()));
		context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(context.document.value.get().value.length), '!', EditSources.cursor({ kind: 'type' })));
		context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(context.document.value.get().value.length), ' ok', otherProviderCompletion()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.authorship, [{ user: 1, ai: 6, external: 3 }]);

		context.disposables.dispose();
	}));

	test('reports who wrote the retained characters of open documents once shutdown starts, and only then', () => runWithFakedTimers({}, async () => {
		const context = setup(undefined, undefined, false, 'one two');
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('one'), 'ONE', chatEdit('request-1')));
		context.document.applyEdit(StringEditWithReason.replace(OffsetRange.emptyAt(context.document.value.get().value.length), '!', EditSources.cursor({ kind: 'type' })));
		await timeout(1500);
		context.lifecycleService.fireShutdown();
		const atShutdown = [...context.authorship];
		context.document.dispose();
		await timeout(10);

		assert.deepStrictEqual({ atShutdown, all: context.authorship }, {
			atShutdown: [{ user: 1, ai: 3, external: 0 }],
			all: [{ user: 1, ai: 3, external: 0 }],
		});

		context.disposables.dispose();
	}));

	test('reports partial Agent Host coverage without dropping workbench attribution', () => runWithFakedTimers({}, async () => {
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => false,
				release: () => { },
			}),
			takeCoverageGap: () => ({
				editCount: 1,
				insertedCount: 42,
			}),
			prepareFlush: async () => undefined,
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('alpha'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.stats.map(event => ({
			externalModifiedCount: event.externalModifiedCount,
			totalModifiedCharacters: event.totalModifiedCharacters,
			agentHostAttributionCoverage: event.agentHostAttributionCoverage,
			agentHostUntrackedEditCount: event.agentHostUntrackedEditCount,
			agentHostUntrackedInsertedCount: event.agentHostUntrackedInsertedCount,
		})), [{
			externalModifiedCount: 8,
			totalModifiedCharacters: 8,
			agentHostAttributionCoverage: 'partial',
			agentHostUntrackedEditCount: 1,
			agentHostUntrackedInsertedCount: 42,
		}]);

		context.disposables.dispose();
	}));

	test('emits workbench telemetry when Agent Host coordination fails', () => runWithFakedTimers({}, async () => {
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => false,
				release: () => { },
			}),
			prepareFlush: async () => {
				throw new Error('Agent Host unavailable');
			},
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.details.map(event => ({
			modifiedCount: event.modifiedCount,
			totalModifiedCount: event.totalModifiedCount,
		})), [{
			modifiedCount: 5,
			totalModifiedCount: 5,
		}]);

		context.disposables.dispose();
	}));

	test('falls back to external telemetry when a matched Agent flush cannot prepare', () => runWithFakedTimers({}, async () => {
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => true,
				release: () => { },
			}),
			prepareFlush: async () => {
				throw new Error('Agent Host unavailable');
			},
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'alpha', chatEdit('request-1')));
		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('alpha'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.details.map(event => event.sourceKey).sort(), [
			'source:Chat.applyEdits',
			'source:reloadFromDisk',
		]);

		context.disposables.dispose();
	}));

	test('falls back to a matched initial external edit when Agent Host is unavailable', () => runWithFakedTimers({}, async () => {
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => true,
				release: () => { },
			}),
			prepareFlush: async () => {
				throw new Error('Agent Host unavailable');
			},
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual(context.details.map(event => ({
			sourceKey: event.sourceKey,
			modifiedCount: event.modifiedCount,
			totalModifiedCount: event.totalModifiedCount,
		})), [{
			sourceKey: 'source:reloadFromDisk',
			modifiedCount: 8,
			totalModifiedCount: 8,
		}]);

		context.disposables.dispose();
	}));

	test('does not fall back when Agent Host attribution is deferred', () => runWithFakedTimers({}, async () => {
		let coverageGapTakeCount = 0;
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => true,
				release: () => { },
			}),
			prepareFlush: async () => {
				throw new AgentHostEditAttributionDeferredError(new Error('Prepare cancelled'));
			},
			takeCoverageGap: () => {
				coverageGapTakeCount++;
				return { editCount: 1, insertedCount: 42 };
			},
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			detailCount: context.details.length,
			statsCount: context.stats.length,
			coverageGapTakeCount,
		}, {
			detailCount: 0,
			statsCount: 0,
			coverageGapTakeCount: 0,
		});

		context.disposables.dispose();
	}));

	test('does not emit external fallback when the Agent Host commit outcome is unknown', () => runWithFakedTimers({}, async () => {
		let coverageGapTakeCount = 0;
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => true,
				release: () => { },
			}),
			prepareFlush: async () => ({
				flushToken: 'flush-1',
				agentModifiedCount: 3,
				commit: async () => {
					throw new AgentHostEditAttributionUnknownOutcomeError(new Error('Transport unavailable'));
				},
			}),
			takeCoverageGap: () => {
				coverageGapTakeCount++;
				return { editCount: 1, insertedCount: 42 };
			},
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.document.applyEdit(StringEditWithReason.replace(context.document.findRange('hello'), 'external', EditSources.reloadFromDisk()));
		await timeout(1500);
		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			detailCount: context.details.length,
			coverageGapTakeCount,
			stats: context.stats.map(event => ({
				otherAIModifiedCount: event.otherAIModifiedCount,
				agentHostModifiedCount: event.agentHostModifiedCount,
				externalModifiedCount: event.externalModifiedCount,
				totalModifiedCharacters: event.totalModifiedCharacters,
			})),
		}, {
			detailCount: 0,
			coverageGapTakeCount: 0,
			stats: [{
				otherAIModifiedCount: 0,
				agentHostModifiedCount: 3,
				externalModifiedCount: 0,
				totalModifiedCharacters: 3,
			}],
		});

		context.disposables.dispose();
	}));

	test('commits zero-retention Agent Host windows', () => runWithFakedTimers({}, async () => {
		const commits: number[] = [];
		const markerService: IAgentHostEditMarkerService = {
			createCorrelation: () => ({
				onDidSuppress: Event.None,
				onDidInvalidate: Event.None,
				register: () => 'observation',
				isSuppressed: () => false,
				release: () => { },
			}),
			prepareFlush: async (_resource, trigger) => trigger === 'hashChange' ? ({
				flushToken: 'flush-1',
				agentModifiedCount: 0,
				commit: async totalModifiedCount => {
					commits.push(totalModifiedCount);
				},
			}) : undefined,
		};
		const context = setup(undefined, markerService);
		await timeout(10);

		context.headHash.set('hash-2', undefined);
		await timeout(10);

		assert.deepStrictEqual({
			commits,
			detailCount: context.details.length,
			statsCount: context.stats.length,
		}, {
			commits: [0],
			detailCount: 0,
			statsCount: 0,
		});

		context.disposables.dispose();
	}));
});

function setup(
	visible: ISettableObservable<boolean> = observableValue('visible', true),
	markerService?: IAgentHostEditMarkerService,
	dirty = false,
	initialValue = 'hello',
	computeDiff: DiffService['computeDiff'] = async (original, modified) => computeStringDiffWithMetadata(original, modified, { maxComputationTimeMs: 500 }, 'advanced'),
) {
	const disposables = new DisposableStore();
	const headHash = observableValue('headHash', 'hash-1');
	const branch = observableValue('branch', 'main');
	const repo = {
		headCommitHashObs: headHash,
		headBranchNameObs: branch,
		isIgnored: async () => false,
	} satisfies IScmRepoAdapter;
	const details: Array<{ sourceKey: string; trigger: string; requestId: string | undefined; statsUuid: string; modifiedCount: number; deltaModifiedCount: number; totalModifiedCount: number }> = [];
	const allDetails: Array<{
		coarseDiffCount?: number;
		mode: string;
		sourceKey: string;
		sourceKeyCleaned: string;
		origin: string | undefined;
		provider: string | undefined;
		modelId: string | undefined;
		autoTier?: string;
		fusionModel?: string;
		conversationId: string | undefined;
		chatSessionId?: string;
		agentSessionId?: string;
		requestId: string | undefined;
		statsUuid: string;
		modifiedCount: number;
		deltaModifiedCount: number;
		totalModifiedCount: number;
	}> = [];
	const stats: Array<{
		coarseDiffCount?: number;
		statsUuid: string;
		otherAIModifiedCount: number;
		agentHostModifiedCount: number;
		externalModifiedCount: number;
		totalModifiedCharacters: number;
		agentHostAttributionCoverage?: 'complete' | 'partial';
		agentHostUntrackedEditCount?: number;
		agentHostUntrackedInsertedCount?: number;
	}> = [];
	const allStats: Array<typeof stats[number] & { mode: string }> = [];
	let uuid = 0;
	const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(), false, undefined, true));
	instantiationService.stub(ITelemetryService, {
		publicLog2(eventName, data) {
			const eventData = data as { mode?: string } | undefined;
			if (eventName === 'editTelemetry.editSources.details') {
				allDetails.push(data as typeof allDetails[number]);
				if (eventData?.mode === 'longterm') {
					details.push(data as typeof details[number]);
				}
			} else if (eventName === 'editTelemetry.editSources.stats') {
				allStats.push(data as typeof allStats[number]);
				if (eventData?.mode === 'longterm') {
					stats.push(data as typeof stats[number]);
				}
			}
		},
	});
	instantiationService.stubInstance(DiffService, { computeDiff });
	instantiationService.stubInstance(ScmAdapter, { getRepo: () => repo });
	instantiationService.stubInstance(UriVisibilityProvider, { isVisible: (_uri, reader) => visible.read(reader) });
	instantiationService.stub(IRandomService, {
		_serviceBrand: undefined,
		generateUuid: () => `stats-${++uuid}`,
		generatePrefixedUuid: namespace => `${namespace}-${++uuid}`,
	});
	const focusTimers = new Map<number, Set<() => void>>();
	instantiationService.stub(IUserAttentionService, {
		_serviceBrand: undefined,
		isVsCodeFocused: constObservable(true),
		isUserActive: constObservable(true),
		hasUserAttention: constObservable(true),
		totalFocusTimeMs: 0,
		fireAfterGivenFocusTimePassed: (duration, callback) => {
			const callbacks = focusTimers.get(duration) ?? new Set();
			focusTimers.set(duration, callbacks);
			callbacks.add(callback);
			return { dispose: () => { callbacks.delete(callback); } };
		},
	});
	instantiationService.stub(ITextFileService, { isDirty: () => dirty });
	const authorship: IDocumentAuthorship[] = [];
	instantiationService.stub(IAiEditTelemetryService, {
		_serviceBrand: undefined,
		createSuggestionId: () => EditSuggestionId.newId(() => 'sgt-test'),
		handleCodeAccepted: () => { },
		handleCodeRejected: () => { },
		reportDocumentAuthorship: data => authorship.push(data),
	});
	instantiationService.stub(ILogService, new NullLogService());

	const workspace = new MutableObservableWorkspace();
	const annotatedDocuments = disposables.add(new AnnotatedDocuments(workspace, instantiationService));
	const lifecycleService = disposables.add(new TestLifecycleService());
	const impl = disposables.add(new EditSourceTrackingImpl(constObservable(true), annotatedDocuments, markerService, instantiationService, lifecycleService));
	const document = disposables.add(workspace.createDocument({
		uri: URI.file('C:\\repo\\file.ts'),
		initialValue,
		languageId: 'typescript',
	}));

	return {
		disposables, document, details, stats, allDetails, allStats, authorship, headHash, branch, impl, lifecycleService, fireFocusTimer: (duration: number) => {
			for (const callback of Array.from(focusTimers.get(duration) ?? [])) {
				callback();
			}
		}
	};
}

function diskReloadEdit(before: string, after: string): StringEditWithReason {
	const store = new DisposableStore();
	try {
		const model = store.add(createTextModel(before));
		const buffer = createTextBuffer(after, DefaultEndOfLine.LF);
		store.add(buffer.disposable);
		const replacements = ModelService._computeEdits(model, buffer.textBuffer).map(edit => StringReplacement.replace(new OffsetRange(
			model.getOffsetAt({ lineNumber: edit.range.startLineNumber, column: edit.range.startColumn }),
			model.getOffsetAt({ lineNumber: edit.range.endLineNumber, column: edit.range.endColumn }),
		), edit.text ?? ''));
		return new StringEditWithReason(replacements, EditSources.reloadFromDisk());
	} finally {
		store.dispose();
	}
}

function otherProviderCompletion() {
	return EditSources.inlineCompletionAccept({
		nes: false,
		requestUuid: 'completion-1',
		languageId: 'typescript',
		providerId: ProviderId.fromExtensionId('acme.completions'),
		correlationId: undefined,
	});
}

function chatEdit(requestId: string) {
	return EditSources.chatApplyEdits({
		modelId: undefined,
		sessionId: 'session-1',
		requestId,
		languageId: 'typescript',
		mode: 'agent',
		extensionId: undefined,
		codeBlockSuggestionId: undefined,
	});
}

class TestExternalEditCorrelation implements IExternalEditCorrelation {
	private readonly _onDidSuppress = new Emitter<string>();
	readonly onDidSuppress = this._onDidSuppress.event;
	private readonly _onDidResolve = new Emitter<IExternalEditCorrelationResolution>();
	readonly onDidResolve = this._onDidResolve.event;
	private readonly _onDidInvalidate = new Emitter<string>();
	readonly onDidInvalidate = this._onDidInvalidate.event;
	private readonly _drain = new DeferredPromise<void>();
	private resolution: IExternalEditCorrelationResolution | undefined;

	constructor(private readonly waitForDrain = false) { }

	register(): string {
		return 'observation';
	}

	isSuppressed(): boolean {
		return this.resolution !== undefined;
	}

	getResolution(): IExternalEditCorrelationResolution | undefined {
		return this.resolution;
	}

	async waitForResolution(_ids: readonly string[], timeoutMs: number): Promise<void> {
		if (this.waitForDrain) {
			await Promise.race([this._drain.p, timeout(timeoutMs)]);
		}
	}

	release(): void { }

	resolve(source: TextModelEditSource): void {
		this.resolution = { id: 'observation', source };
		this._onDidSuppress.fire('observation');
		this._onDidResolve.fire(this.resolution);
	}

	completeDrain(): void {
		this._drain.complete();
	}
}
