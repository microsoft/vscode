/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { ModifierKeyEmitter } from '../../../../../base/browser/dom.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IMenu, IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { CoreEditingCommands, CoreNavigationCommands } from '../../../../browser/coreCommands.js';
import { IEditorOptions } from '../../../../common/config/editorOptions.js';
import { EditOperation } from '../../../../common/core/editOperation.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { Handler } from '../../../../common/editorCommon.js';
import { MetadataConsts } from '../../../../common/encodedTokenAttributes.js';
import { CompletionItemKind, CompletionItemProvider, CompletionList, CompletionTriggerKind, EncodedTokenizationResult, InlineCompletionsProvider, IState, TokenizationRegistry } from '../../../../common/languages.js';
import { ILanguageService } from '../../../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { NullState } from '../../../../common/languages/nullTokenize.js';
import { ITextModel } from '../../../../common/model.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { IEditorWorkerService } from '../../../../common/services/editorWorker.js';
import { ILanguageFeaturesService } from '../../../../common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { createTestCodeEditor, ITestCodeEditor, withAsyncTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { createModelServices, createTextModel, instantiateTextModel } from '../../../../test/common/testTextModel.js';
import { InlineCompletionsController } from '../../../inlineCompletions/browser/controller/inlineCompletionsController.js';
import { InlineSuggestionsView } from '../../../inlineCompletions/browser/view/inlineSuggestionsView.js';
import { SnippetController2 } from '../../../snippet/browser/snippetController2.js';
import { getSnippetSuggestSupport, setSnippetSuggestSupport } from '../../browser/suggest.js';
import { SuggestController } from '../../browser/suggestController.js';
import { ISuggestMemoryService } from '../../browser/suggestMemory.js';
import { LineContext, SuggestModel } from '../../browser/suggestModel.js';
import { ISelectedSuggestion } from '../../browser/suggestWidget.js';


function createMockEditor(model: TextModel, languageFeaturesService: ILanguageFeaturesService): ITestCodeEditor {

	const storeService = new InMemoryStorageService();
	const editor = createTestCodeEditor(model, {
		serviceCollection: new ServiceCollection(
			[ILanguageFeaturesService, languageFeaturesService],
			[ITelemetryService, NullTelemetryService],
			[IStorageService, storeService],
			[IKeybindingService, new MockKeybindingService()],
			[ISuggestMemoryService, new class implements ISuggestMemoryService {
				declare readonly _serviceBrand: undefined;
				memorize(): void {
				}
				select(): number {
					return -1;
				}
			}],
			[ILabelService, new class extends mock<ILabelService>() { }],
			[IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() { }],
			[IEnvironmentService, new class extends mock<IEnvironmentService>() {
				override isBuilt: boolean = true;
				override isExtensionDevelopment: boolean = false;
			}],
		),
	});
	const ctrl = editor.registerAndInstantiateContribution(SnippetController2.ID, SnippetController2);
	editor.hasWidgetFocus = () => true;

	editor.registerDisposable(ctrl);
	editor.registerDisposable(storeService);
	return editor;
}

suite('SuggestModel - Context', function () {
	const OUTER_LANGUAGE_ID = 'outerMode';
	const INNER_LANGUAGE_ID = 'innerMode';

	class OuterMode extends Disposable {
		public readonly languageId = OUTER_LANGUAGE_ID;
		constructor(
			@ILanguageService languageService: ILanguageService,
			@ILanguageConfigurationService languageConfigurationService: ILanguageConfigurationService,
		) {
			super();
			this._register(languageService.registerLanguage({ id: this.languageId }));
			this._register(languageConfigurationService.register(this.languageId, {}));

			this._register(TokenizationRegistry.register(this.languageId, {
				getInitialState: (): IState => NullState,
				tokenize: undefined!,
				tokenizeEncoded: (line: string, hasEOL: boolean, state: IState): EncodedTokenizationResult => {
					const tokensArr: number[] = [];
					let prevLanguageId: string | undefined = undefined;
					for (let i = 0; i < line.length; i++) {
						const languageId = (line.charAt(i) === 'x' ? INNER_LANGUAGE_ID : OUTER_LANGUAGE_ID);
						const encodedLanguageId = languageService.languageIdCodec.encodeLanguageId(languageId);
						if (prevLanguageId !== languageId) {
							tokensArr.push(i);
							tokensArr.push((encodedLanguageId << MetadataConsts.LANGUAGEID_OFFSET));
						}
						prevLanguageId = languageId;
					}

					const tokens = new Uint32Array(tokensArr.length);
					for (let i = 0; i < tokens.length; i++) {
						tokens[i] = tokensArr[i];
					}
					return new EncodedTokenizationResult(tokens, [], state);
				}
			}));
		}
	}

	class InnerMode extends Disposable {
		public readonly languageId = INNER_LANGUAGE_ID;
		constructor(
			@ILanguageService languageService: ILanguageService,
			@ILanguageConfigurationService languageConfigurationService: ILanguageConfigurationService
		) {
			super();
			this._register(languageService.registerLanguage({ id: this.languageId }));
			this._register(languageConfigurationService.register(this.languageId, {}));
		}
	}

	const assertAutoTrigger = (model: TextModel, offset: number, expected: boolean, message?: string): void => {
		const pos = model.getPositionAt(offset);
		const editor = createMockEditor(model, new LanguageFeaturesService());
		editor.setPosition(pos);
		assert.strictEqual(LineContext.shouldAutoTrigger(editor), expected, message);
		editor.dispose();
	};

	let disposables: DisposableStore;

	setup(() => {
		disposables = new DisposableStore();
	});

	teardown(function () {
		disposables.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('Context - shouldAutoTrigger', function () {
		const model = createTextModel('Das Pferd frisst keinen Gurkensalat - Philipp Reis 1861.\nWer hat\'s erfunden?');
		disposables.add(model);

		assertAutoTrigger(model, 3, true, 'end of word, Das|');
		assertAutoTrigger(model, 4, false, 'no word Das |');
		assertAutoTrigger(model, 1, true, 'typing a single character before a word: D|as');
		assertAutoTrigger(model, 55, false, 'number, 1861|');
		model.dispose();
	});

	test('shouldAutoTrigger at embedded language boundaries', () => {
		const disposables = new DisposableStore();
		const instantiationService = createModelServices(disposables);
		const outerMode = disposables.add(instantiationService.createInstance(OuterMode));
		disposables.add(instantiationService.createInstance(InnerMode));

		const model = disposables.add(instantiateTextModel(instantiationService, 'a<xx>a<x>', outerMode.languageId));

		assertAutoTrigger(model, 1, true, 'a|<x — should trigger at end of word');
		assertAutoTrigger(model, 2, false, 'a<|x — should NOT trigger at start of word');
		assertAutoTrigger(model, 3, true, 'a<x|x —  should trigger after typing a single character before a word');
		assertAutoTrigger(model, 4, true, 'a<xx|> — should trigger at boundary between languages');
		assertAutoTrigger(model, 5, false, 'a<xx>|a — should NOT trigger at start of word');
		assertAutoTrigger(model, 6, true, 'a<xx>a|< — should trigger at end of word');
		assertAutoTrigger(model, 8, true, 'a<xx>a<x|> — should trigger at end of word at boundary');

		disposables.dispose();
	});
});

suite('SuggestModel - TriggerAndCancelOracle', function () {


	function getDefaultSuggestRange(model: ITextModel, position: Position) {
		const wordUntil = model.getWordUntilPosition(position);
		return new Range(position.lineNumber, wordUntil.startColumn, position.lineNumber, wordUntil.endColumn);
	}

	const alwaysEmptySupport: CompletionItemProvider = {
		_debugDisplayName: 'test',
		provideCompletionItems(doc, pos): CompletionList {
			return {
				incomplete: false,
				suggestions: []
			};
		}
	};

	const alwaysSomethingSupport: CompletionItemProvider = {
		_debugDisplayName: 'test',
		provideCompletionItems(doc, pos): CompletionList {
			return {
				incomplete: false,
				suggestions: [{
					label: doc.getWordUntilPosition(pos).word,
					kind: CompletionItemKind.Property,
					insertText: 'foofoo',
					range: getDefaultSuggestRange(doc, pos)
				}]
			};
		}
	};

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let model: TextModel;
	const languageFeaturesService = new LanguageFeaturesService();
	const registry = languageFeaturesService.completionProvider;

	setup(function () {
		model = createTextModel('abc def', undefined, undefined, URI.parse('test:somefile.ttt'));
		disposables.add(model);
	});

	function withOracle(callback: (model: SuggestModel, editor: ITestCodeEditor) => any): Promise<any> {

		return new Promise((resolve, reject) => {
			const editor = createMockEditor(model, languageFeaturesService);
			const oracle = editor.invokeWithinContext(accessor => accessor.get(IInstantiationService).createInstance(SuggestModel, editor));
			disposables.add(oracle);
			disposables.add(editor);

			try {
				resolve(callback(oracle, editor));
			} catch (err) {
				reject(err);
			}
		});
	}

	function assertEvent<E>(event: Event<E>, action: () => any, assert: (e: E) => any) {
		return new Promise((resolve, reject) => {
			const sub = event(e => {
				sub.dispose();
				try {
					resolve(assert(e));
				} catch (err) {
					reject(err);
				}
			});
			try {
				action();
			} catch (err) {
				sub.dispose();
				reject(err);
			}
		});
	}

	test('events - cancel/trigger', function () {
		return withOracle(model => {

			return Promise.all([

				assertEvent(model.onDidTrigger, function () {
					model.trigger({ auto: true });
				}, function (event) {
					assert.strictEqual(event.auto, true);

					return assertEvent(model.onDidCancel, function () {
						model.cancel();
					}, function (event) {
						assert.strictEqual(event.retrigger, false);
					});
				}),

				assertEvent(model.onDidTrigger, function () {
					model.trigger({ auto: true });
				}, function (event) {
					assert.strictEqual(event.auto, true);
				}),

				assertEvent(model.onDidTrigger, function () {
					model.trigger({ auto: false });
				}, function (event) {
					assert.strictEqual(event.auto, false);
				})
			]);
		});
	});


	test('events - suggest/empty', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysEmptySupport));

		return withOracle(model => {
			return Promise.all([
				assertEvent(model.onDidCancel, function () {
					model.trigger({ auto: true });
				}, function (event) {
					assert.strictEqual(event.retrigger, false);
				}),
				assertEvent(model.onDidSuggest, function () {
					model.trigger({ auto: false });
				}, function (event) {
					assert.strictEqual(event.triggerOptions.auto, false);
					assert.strictEqual(event.isFrozen, false);
					assert.strictEqual(event.completionModel.items.length, 0);
				})
			]);
		});
	});

	test('trigger - on type', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		return withOracle((model, editor) => {
			return assertEvent(model.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 4 });
				editor.trigger('keyboard', Handler.Type, { text: 'd' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;

				assert.strictEqual(first.provider, alwaysSomethingSupport);
			});
		});
	});

	test('#17400: Keep filtering suggestModel.ts after space', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: false,
					suggestions: [{
						label: 'My Table',
						kind: CompletionItemKind.Property,
						insertText: 'My Table',
						range: getDefaultSuggestRange(doc, pos)
					}]
				};
			}
		}));

		model.setValue('');

		return withOracle((model, editor) => {

			return assertEvent(model.onDidSuggest, () => {
				// make sure completionModel starts here!
				model.trigger({ auto: true });
			}, event => {

				return assertEvent(model.onDidSuggest, () => {
					editor.setPosition({ lineNumber: 1, column: 1 });
					editor.trigger('keyboard', Handler.Type, { text: 'My' });

				}, event => {
					assert.strictEqual(event.triggerOptions.auto, true);
					assert.strictEqual(event.completionModel.items.length, 1);
					const [first] = event.completionModel.items;
					assert.strictEqual(first.completion.label, 'My Table');

					return assertEvent(model.onDidSuggest, () => {
						editor.setPosition({ lineNumber: 1, column: 3 });
						editor.trigger('keyboard', Handler.Type, { text: ' ' });

					}, event => {
						assert.strictEqual(event.triggerOptions.auto, true);
						assert.strictEqual(event.completionModel.items.length, 1);
						const [first] = event.completionModel.items;
						assert.strictEqual(first.completion.label, 'My Table');
					});
				});
			});
		});
	});

	test('#21484: Trigger character always force a new completion session', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: false,
					suggestions: [{
						label: 'foo.bar',
						kind: CompletionItemKind.Property,
						insertText: 'foo.bar',
						range: Range.fromPositions(pos.with(undefined, 1), pos)
					}]
				};
			}
		}));

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['.'],
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: false,
					suggestions: [{
						label: 'boom',
						kind: CompletionItemKind.Property,
						insertText: 'boom',
						range: Range.fromPositions(
							pos.delta(0, doc.getLineContent(pos.lineNumber)[pos.column - 2] === '.' ? 0 : -1),
							pos
						)
					}]
				};
			}
		}));

		model.setValue('');

		return withOracle(async (model, editor) => {

			await assertEvent(model.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 1 });
				editor.trigger('keyboard', Handler.Type, { text: 'foo' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;
				assert.strictEqual(first.completion.label, 'foo.bar');

			});

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: '.' });

			}, event => {
				// SYNC
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;
				assert.strictEqual(first.completion.label, 'foo.bar');
			});

			await assertEvent(model.onDidSuggest, () => {
				// nothing -> triggered by the trigger character typing (see above)

			}, event => {
				// ASYNC
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
				const [first, second] = event.completionModel.items;
				assert.strictEqual(first.completion.label, 'foo.bar');
				assert.strictEqual(second.completion.label, 'boom');
			});
		});
	});

	test('Intellisense Completion doesn\'t respect space after equal sign (.html file), #29353 [1/2]', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		return withOracle((model, editor) => {

			editor.getModel()!.setValue('fo');
			editor.setPosition({ lineNumber: 1, column: 3 });

			return assertEvent(model.onDidSuggest, () => {
				model.trigger({ auto: false });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, false);
				assert.strictEqual(event.isFrozen, false);
				assert.strictEqual(event.completionModel.items.length, 1);

				return assertEvent(model.onDidCancel, () => {
					editor.trigger('keyboard', Handler.Type, { text: '+' });
				}, event => {
					assert.strictEqual(event.retrigger, false);
				});
			});
		});
	});

	test('Intellisense Completion doesn\'t respect space after equal sign (.html file), #29353 [2/2]', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		return withOracle((model, editor) => {

			editor.getModel()!.setValue('fo');
			editor.setPosition({ lineNumber: 1, column: 3 });

			return assertEvent(model.onDidSuggest, () => {
				model.trigger({ auto: false });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, false);
				assert.strictEqual(event.isFrozen, false);
				assert.strictEqual(event.completionModel.items.length, 1);

				return assertEvent(model.onDidCancel, () => {
					editor.trigger('keyboard', Handler.Type, { text: ' ' });
				}, event => {
					assert.strictEqual(event.retrigger, false);
				});
			});
		});
	});

	test('Incomplete suggestion results cause re-triggering when typing w/o further context, #28400 (1/2)', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: true,
					suggestions: [{
						label: 'foo',
						kind: CompletionItemKind.Property,
						insertText: 'foo',
						range: Range.fromPositions(pos.with(undefined, 1), pos)
					}]
				};
			}
		}));

		return withOracle((model, editor) => {

			editor.getModel()!.setValue('foo');
			editor.setPosition({ lineNumber: 1, column: 4 });

			return assertEvent(model.onDidSuggest, () => {
				model.trigger({ auto: false });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, false);
				assert.strictEqual(event.completionModel.getIncompleteProvider().size, 1);
				assert.strictEqual(event.completionModel.items.length, 1);

				return assertEvent(model.onDidCancel, () => {
					editor.trigger('keyboard', Handler.Type, { text: ';' });
				}, event => {
					assert.strictEqual(event.retrigger, false);
				});
			});
		});
	});

	test('Incomplete suggestion results cause re-triggering when typing w/o further context, #28400 (2/2)', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: true,
					suggestions: [{
						label: 'foo;',
						kind: CompletionItemKind.Property,
						insertText: 'foo',
						range: Range.fromPositions(pos.with(undefined, 1), pos)
					}]
				};
			}
		}));

		return withOracle((model, editor) => {

			editor.getModel()!.setValue('foo');
			editor.setPosition({ lineNumber: 1, column: 4 });

			return assertEvent(model.onDidSuggest, () => {
				model.trigger({ auto: false });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, false);
				assert.strictEqual(event.completionModel.getIncompleteProvider().size, 1);
				assert.strictEqual(event.completionModel.items.length, 1);

				return assertEvent(model.onDidSuggest, () => {
					// while we cancel incrementally enriching the set of
					// completions we still filter against those that we have
					// until now
					editor.trigger('keyboard', Handler.Type, { text: ';' });
				}, event => {
					assert.strictEqual(event.triggerOptions.auto, false);
					assert.strictEqual(event.completionModel.getIncompleteProvider().size, 1);
					assert.strictEqual(event.completionModel.items.length, 1);

				});
			});
		});
	});

	test('Trigger character is provided in suggest context', function () {
		let triggerCharacter = '';
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['.'],
			provideCompletionItems(doc, pos, context): CompletionList {
				assert.strictEqual(context.triggerKind, CompletionTriggerKind.TriggerCharacter);
				triggerCharacter = context.triggerCharacter!;
				return {
					incomplete: false,
					suggestions: [
						{
							label: 'foo.bar',
							kind: CompletionItemKind.Property,
							insertText: 'foo.bar',
							range: Range.fromPositions(pos.with(undefined, 1), pos)
						}
					]
				};
			}
		}));

		model.setValue('');

		return withOracle((model, editor) => {

			return assertEvent(model.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 1 });
				editor.trigger('keyboard', Handler.Type, { text: 'foo.' });
			}, event => {
				assert.strictEqual(triggerCharacter, '.');
			});
		});
	});

	test('Mac press and hold accent character insertion does not update suggestions, #35269', function () {
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: true,
					suggestions: [{
						label: 'abc',
						kind: CompletionItemKind.Property,
						insertText: 'abc',
						range: Range.fromPositions(pos.with(undefined, 1), pos)
					}, {
						label: 'äbc',
						kind: CompletionItemKind.Property,
						insertText: 'äbc',
						range: Range.fromPositions(pos.with(undefined, 1), pos)
					}]
				};
			}
		}));

		model.setValue('');
		return withOracle((model, editor) => {

			return assertEvent(model.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 1 });
				editor.trigger('keyboard', Handler.Type, { text: 'a' });
			}, event => {
				assert.strictEqual(event.completionModel.items.length, 1);
				assert.strictEqual(event.completionModel.items[0].completion.label, 'abc');

				return assertEvent(model.onDidSuggest, () => {
					editor.executeEdits('test', [EditOperation.replace(new Range(1, 1, 1, 2), 'ä')]);

				}, event => {
					// suggest model changed to äbc
					assert.strictEqual(event.completionModel.items.length, 1);
					assert.strictEqual(event.completionModel.items[0].completion.label, 'äbc');

				});
			});
		});
	});

	test('Backspace should not always cancel code completion, #36491', function () {
		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		return withOracle(async (model, editor) => {
			await assertEvent(model.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 4 });
				editor.trigger('keyboard', Handler.Type, { text: 'd' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;

				assert.strictEqual(first.provider, alwaysSomethingSupport);
			});

			await assertEvent(model.onDidSuggest, () => {
				editor.runCommand(CoreEditingCommands.DeleteLeft, null);

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;

				assert.strictEqual(first.provider, alwaysSomethingSupport);
			});
		});
	});

	test('Text changes for completion CodeAction are affected by the completion #39893', function () {
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return {
					incomplete: true,
					suggestions: [{
						label: 'bar',
						kind: CompletionItemKind.Property,
						insertText: 'bar',
						range: Range.fromPositions(pos.delta(0, -2), pos),
						additionalTextEdits: [{
							text: ', bar',
							range: { startLineNumber: 1, endLineNumber: 1, startColumn: 17, endColumn: 17 }
						}]
					}]
				};
			}
		}));

		model.setValue('ba; import { foo } from "./b"');

		return withOracle(async (sugget, editor) => {
			class TestCtrl extends SuggestController {
				_insertSuggestion_publicForTest(item: ISelectedSuggestion, flags: number = 0) {
					super._insertSuggestion(item, flags);
				}
			}
			const ctrl = <TestCtrl>editor.registerAndInstantiateContribution(TestCtrl.ID, TestCtrl);
			editor.registerAndInstantiateContribution(SnippetController2.ID, SnippetController2);

			await assertEvent(sugget.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 3 });
				sugget.trigger({ auto: false });
			}, event => {

				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;
				assert.strictEqual(first.completion.label, 'bar');

				ctrl._insertSuggestion_publicForTest({ item: first, index: 0, model: event.completionModel });
			});

			assert.strictEqual(
				model.getValue(),
				'bar; import { foo, bar } from "./b"'
			);
		});
	});

	test('Completion unexpectedly triggers on second keypress of an edit group in a snippet #43523', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		return withOracle((model, editor) => {
			return assertEvent(model.onDidSuggest, () => {
				editor.setValue('d');
				editor.setSelection(new Selection(1, 1, 1, 2));
				editor.trigger('keyboard', Handler.Type, { text: 'e' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				const [first] = event.completionModel.items;

				assert.strictEqual(first.provider, alwaysSomethingSupport);
			});
		});
	});


	test('Fails to render completion details #47988', function () {

		let disposeA = 0;
		let disposeB = 0;

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				return {
					incomplete: true,
					suggestions: [{
						kind: CompletionItemKind.Folder,
						label: 'CompleteNot',
						insertText: 'Incomplete',
						sortText: 'a',
						range: getDefaultSuggestRange(doc, pos)
					}],
					dispose() { disposeA += 1; }
				};
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				return {
					incomplete: false,
					suggestions: [{
						kind: CompletionItemKind.Folder,
						label: 'Complete',
						insertText: 'Complete',
						sortText: 'z',
						range: getDefaultSuggestRange(doc, pos)
					}],
					dispose() { disposeB += 1; }
				};
			},
			resolveCompletionItem(item) {
				return item;
			},
		}));

		return withOracle(async (model, editor) => {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('');
				editor.setSelection(new Selection(1, 1, 1, 1));
				editor.trigger('keyboard', Handler.Type, { text: 'c' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(disposeA, 0);
				assert.strictEqual(disposeB, 0);
			});

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: 'o' });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);

				// clean up
				model.clear();
				assert.strictEqual(disposeA, 2); // provide got called two times!
				assert.strictEqual(disposeB, 1);
			});

		});
	});


	test('Trigger (full) completions when (incomplete) completions are already active #99504', function () {

		let countA = 0;
		let countB = 0;

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				countA += 1;
				return {
					incomplete: false, // doesn't matter if incomplete or not
					suggestions: [{
						kind: CompletionItemKind.Class,
						label: 'Z aaa',
						insertText: 'Z aaa',
						range: new Range(1, 1, pos.lineNumber, pos.column)
					}],
				};
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				countB += 1;
				if (!doc.getWordUntilPosition(pos).word.startsWith('a')) {
					return;
				}
				return {
					incomplete: false,
					suggestions: [{
						kind: CompletionItemKind.Folder,
						label: 'aaa',
						insertText: 'aaa',
						range: getDefaultSuggestRange(doc, pos)
					}],
				};
			},
		}));

		return withOracle(async (model, editor) => {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('');
				editor.setSelection(new Selection(1, 1, 1, 1));
				editor.trigger('keyboard', Handler.Type, { text: 'Z' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'Z aaa');
			});

			await assertEvent(model.onDidSuggest, () => {
				// started another word: Z a|
				// item should be: Z aaa, aaa
				editor.trigger('keyboard', Handler.Type, { text: ' a' });
			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'Z aaa');
				assert.strictEqual(event.completionModel.items[1].textLabel, 'aaa');

				assert.strictEqual(countA, 1); // should we keep the suggestions from the "active" provider?, Yes! See: #106573
				assert.strictEqual(countB, 2);
			});
		});
	});

	test('registerCompletionItemProvider with letters as trigger characters block other completion items to show up #127815', async function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				return {
					suggestions: [{
						kind: CompletionItemKind.Class,
						label: 'AAAA',
						insertText: 'WordTriggerA',
						range: new Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column)
					}],
				};
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['a', '.'],
			provideCompletionItems(doc, pos) {
				return {
					suggestions: [{
						kind: CompletionItemKind.Class,
						label: 'AAAA',
						insertText: 'AutoTriggerA',
						range: new Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column)
					}],
				};
			},
		}));

		return withOracle(async (model, editor) => {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('');
				editor.setSelection(new Selection(1, 1, 1, 1));
				editor.trigger('keyboard', Handler.Type, { text: '.' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
			});


			editor.getModel().setValue('');

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('');
				editor.setSelection(new Selection(1, 1, 1, 1));
				editor.trigger('keyboard', Handler.Type, { text: 'a' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
			});
		});
	});

	test('Unexpected suggest scoring #167242', async function () {
		disposables.add(registry.register('*', {
			// word-based
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				const word = doc.getWordUntilPosition(pos);
				return {
					suggestions: [{
						kind: CompletionItemKind.Text,
						label: 'pull',
						insertText: 'pull',
						range: new Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn)
					}],
				};
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			// JSON-based
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				return {
					suggestions: [{
						kind: CompletionItemKind.Class,
						label: 'git.pull',
						insertText: 'git.pull',
						range: new Range(pos.lineNumber, 1, pos.lineNumber, pos.column)
					}],
				};
			},
		}));

		return withOracle(async function (model, editor) {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('gi');
				editor.setSelection(new Selection(1, 3, 1, 3));
				editor.trigger('keyboard', Handler.Type, { text: 't' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'git.pull');
			});

			editor.trigger('keyboard', Handler.Type, { text: '.' });

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: 'p' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 1);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'git.pull');
			});
		});
	});

	test('Completion list closes unexpectedly when typing a digit after a word separator #169390', function () {

		const requestCounts = [0, 0];

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',

			provideCompletionItems(doc, pos) {
				requestCounts[0] += 1;
				return {
					suggestions: [{
						kind: CompletionItemKind.Text,
						label: 'foo-20',
						insertText: 'foo-20',
						range: new Range(pos.lineNumber, 1, pos.lineNumber, pos.column)
					}, {
						kind: CompletionItemKind.Text,
						label: 'foo-hello',
						insertText: 'foo-hello',
						range: new Range(pos.lineNumber, 1, pos.lineNumber, pos.column)
					}],
				};
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['2'],
			provideCompletionItems(doc, pos, ctx) {
				requestCounts[1] += 1;
				if (ctx.triggerKind !== CompletionTriggerKind.TriggerCharacter) {
					return;
				}
				return {
					suggestions: [{
						kind: CompletionItemKind.Class,
						label: 'foo-210',
						insertText: 'foo-210',
						range: new Range(pos.lineNumber, 1, pos.lineNumber, pos.column)
					}],
				};
			},
		}));

		return withOracle(async function (model, editor) {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('foo');
				editor.setSelection(new Selection(1, 4, 1, 4));
				model.trigger({ auto: false });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, false);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'foo-20');
				assert.strictEqual(event.completionModel.items[1].textLabel, 'foo-hello');
			});

			editor.trigger('keyboard', Handler.Type, { text: '-' });


			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: '2' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'foo-20');
				assert.strictEqual(event.completionModel.items[1].textLabel, 'foo-210');
				assert.deepStrictEqual(requestCounts, [1, 2]);
			});
		});
	});

	test('Completion list is filtered when typing a number after a hyphen #188162', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos) {
				return {
					suggestions: ['foo-1', 'foo-2'].map(label => ({
						kind: CompletionItemKind.Text,
						label,
						insertText: label,
						range: new Range(pos.lineNumber, 1, pos.lineNumber, pos.column)
					}))
				};
			}
		}));

		return withOracle(async function (model, editor) {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('foo');
				editor.setSelection(new Selection(1, 4, 1, 4));
				model.trigger({ auto: true });
			}, () => { });

			editor.trigger('keyboard', Handler.Type, { text: '-' });

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: '2' });
			}, event => {
				assert.deepStrictEqual(event.completionModel.items.map(item => item.textLabel), ['foo-2']);
			});
		});
	});

	test('Set refilter-flag, keep triggerKind', function () {

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['.'],
			provideCompletionItems(doc, pos, ctx) {
				return {
					suggestions: [{
						label: doc.getWordUntilPosition(pos).word || 'hello',
						kind: CompletionItemKind.Property,
						insertText: 'foofoo',
						range: getDefaultSuggestRange(doc, pos)
					}]
				};
			},
		}));

		return withOracle(async function (model, editor) {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('foo');
				editor.setSelection(new Selection(1, 4, 1, 4));
				editor.trigger('keyboard', Handler.Type, { text: 'o' });


			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.triggerOptions.triggerCharacter, undefined);
				assert.strictEqual(event.triggerOptions.triggerKind, undefined);
				assert.strictEqual(event.completionModel.items.length, 1);
			});

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: '.' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.triggerOptions.refilter, undefined);
				assert.strictEqual(event.triggerOptions.triggerCharacter, '.');
				assert.strictEqual(event.triggerOptions.triggerKind, CompletionTriggerKind.TriggerCharacter);
				assert.strictEqual(event.completionModel.items.length, 1);
			});

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: 'h' });

			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.triggerOptions.refilter, true);
				assert.strictEqual(event.triggerOptions.triggerCharacter, '.');
				assert.strictEqual(event.triggerOptions.triggerKind, CompletionTriggerKind.TriggerCharacter);
				assert.strictEqual(event.completionModel.items.length, 1);
			});
		});
	});

	test('Snippets gone from IntelliSense #173244', function () {

		const snippetProvider: CompletionItemProvider = {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos, ctx) {
				return {
					suggestions: [{
						label: 'log',
						kind: CompletionItemKind.Snippet,
						insertText: 'log',
						range: getDefaultSuggestRange(doc, pos)
					}]
				};
			}
		};
		const old = setSnippetSuggestSupport(snippetProvider);

		disposables.add(toDisposable(() => {
			if (getSnippetSuggestSupport() === snippetProvider) {
				setSnippetSuggestSupport(old);
			}
		}));

		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['.'],
			provideCompletionItems(doc, pos, ctx) {
				return {
					suggestions: [{
						label: 'locals',
						kind: CompletionItemKind.Property,
						insertText: 'locals',
						range: getDefaultSuggestRange(doc, pos)
					}],
					incomplete: true
				};
			},
		}));

		return withOracle(async function (model, editor) {

			await assertEvent(model.onDidSuggest, () => {
				editor.setValue('');
				editor.setSelection(new Selection(1, 1, 1, 1));
				editor.trigger('keyboard', Handler.Type, { text: 'l' });


			}, event => {
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.triggerOptions.triggerCharacter, undefined);
				assert.strictEqual(event.triggerOptions.triggerKind, undefined);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'locals');
				assert.strictEqual(event.completionModel.items[1].textLabel, 'log');
			});

			await assertEvent(model.onDidSuggest, () => {
				editor.trigger('keyboard', Handler.Type, { text: 'o' });

			}, event => {
				assert.strictEqual(event.triggerOptions.triggerKind, CompletionTriggerKind.TriggerForIncompleteCompletions);
				assert.strictEqual(event.triggerOptions.auto, true);
				assert.strictEqual(event.completionModel.items.length, 2);
				assert.strictEqual(event.completionModel.items[0].textLabel, 'locals');
				assert.strictEqual(event.completionModel.items[1].textLabel, 'log');
			});

		});
	});

	test('offWhenInlineCompletions - allows quick suggest when inline provider returns empty results', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		// Register a dummy inline completions provider that returns no items
		const inlineProvider: InlineCompletionsProvider = {
			provideInlineCompletions: () => ({ items: [] }),
			disposeInlineCompletions: () => { }
		};
		disposables.add(languageFeaturesService.inlineCompletionsProvider.register({ scheme: 'test' }, inlineProvider));

		return withOracle((suggestOracle, editor) => {
			editor.updateOptions({ quickSuggestions: { comments: 'off', strings: 'off', other: 'offWhenInlineCompletions' } });

			// Without an InlineCompletionsController, the fallback triggers immediately
			return assertEvent(suggestOracle.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 4 });
				editor.trigger('keyboard', Handler.Type, { text: 'd' });
			}, suggestEvent => {
				assert.strictEqual(suggestEvent.triggerOptions.auto, true);
			});
		});
	});

	test('offWhenInlineCompletions - allows quick suggest when no inline provider exists', function () {

		disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

		// No inline completions provider registered for 'test' scheme

		return withOracle((suggestOracle, editor) => {
			editor.updateOptions({ quickSuggestions: { comments: 'off', strings: 'off', other: 'offWhenInlineCompletions' } });

			return assertEvent(suggestOracle.onDidSuggest, () => {
				editor.setPosition({ lineNumber: 1, column: 4 });
				editor.trigger('keyboard', Handler.Type, { text: 'd' });
			}, suggestEvent => {
				assert.strictEqual(suggestEvent.triggerOptions.auto, true);
				assert.strictEqual(suggestEvent.completionModel.items.length, 1);
			});
		});
	});

	test('offWhenInlineCompletions - allows quick suggest when inlineSuggest is disabled', function () {
		return runWithFakedTimers({ useFakeTimers: true }, () => {
			disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

			// Register a dummy inline completions provider
			const inlineProvider: InlineCompletionsProvider = {
				provideInlineCompletions: () => ({ items: [] }),
				disposeInlineCompletions: () => { }
			};
			disposables.add(languageFeaturesService.inlineCompletionsProvider.register({ scheme: 'test' }, inlineProvider));

			return withOracle((suggestOracle, editor) => {
				editor.updateOptions({
					quickSuggestions: { comments: 'off', strings: 'off', other: 'offWhenInlineCompletions' },
					inlineSuggest: { enabled: false }
				});

				return assertEvent(suggestOracle.onDidSuggest, () => {
					editor.setPosition({ lineNumber: 1, column: 4 });
					editor.trigger('keyboard', Handler.Type, { text: 'd' });
				}, suggestEvent => {
					assert.strictEqual(suggestEvent.triggerOptions.auto, true);
					assert.strictEqual(suggestEvent.completionModel.items.length, 1);
				});
			});
		});
	});

	test('string shorthand - "off" disables quick suggestions for all token types', function () {
		return runWithFakedTimers({ useFakeTimers: true }, () => {

			disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

			return withOracle((suggestOracle, editor) => {
				// Use string shorthand instead of object form
				editor.updateOptions({ quickSuggestions: 'off' });

				return new Promise<void>((resolve, reject) => {
					const sub = suggestOracle.onDidSuggest(() => {
						sub.dispose();
						reject(new Error('Quick suggestions should have been suppressed by string shorthand "off"'));
					});

					editor.setPosition({ lineNumber: 1, column: 4 });
					editor.trigger('keyboard', Handler.Type, { text: 'd' });

					setTimeout(() => {
						sub.dispose();
						resolve();
					}, 200);
				});
			});
		});
	});

	test('string shorthand - "offWhenInlineCompletions" allows quick suggest when inline provider returns empty', function () {
		return runWithFakedTimers({ useFakeTimers: true }, () => {
			disposables.add(registry.register({ scheme: 'test' }, alwaysSomethingSupport));

			const inlineProvider: InlineCompletionsProvider = {
				provideInlineCompletions: () => ({ items: [] }),
				disposeInlineCompletions: () => { }
			};
			disposables.add(languageFeaturesService.inlineCompletionsProvider.register({ scheme: 'test' }, inlineProvider));

			return withOracle((suggestOracle, editor) => {
				// Use string shorthand - applies to all token types
				editor.updateOptions({ quickSuggestions: 'offWhenInlineCompletions' });

				// Without InlineCompletionsController, the fallback triggers immediately
				return assertEvent(suggestOracle.onDidSuggest, () => {
					editor.setPosition({ lineNumber: 1, column: 4 });
					editor.trigger('keyboard', Handler.Type, { text: 'd' });
				}, suggestEvent => {
					assert.strictEqual(suggestEvent.triggerOptions.auto, true);
				});
			});
		});
	});

	/**
	 * Suggests `abc` and `index` for the word at the cursor, triggered by `@`, and asks to be
	 * queried again as the user types, as the file mentions of the chat input do.
	 */
	const mentionSupport: CompletionItemProvider = {
		_debugDisplayName: 'test',
		triggerCharacters: ['@'],
		provideCompletionItems(doc, pos): CompletionList {
			return {
				incomplete: true,
				suggestions: ['abc', 'index'].map(label => ({ label, kind: CompletionItemKind.Property, insertText: label, range: getDefaultSuggestRange(doc, pos) }))
			};
		}
	};

	/**
	 * Types the keys into an empty editor with the given options, and records what suggestions
	 * show after each of them, or that they closed.
	 */
	async function recordSuggestions(options: IEditorOptions, keys: string[]): Promise<string[]> {
		model.setValue('');
		const editor = createMockEditor(model, languageFeaturesService);
		const suggestModel = editor.invokeWithinContext(accessor => accessor.get(IInstantiationService).createInstance(SuggestModel, editor));
		const store = new DisposableStore();
		try {
			editor.updateOptions(options);
			const transcript: string[] = [];
			store.add(suggestModel.onDidSuggest(e => transcript.push(`${editor.getValue()}: ${e.completionModel.items.map(item => item.textLabel).join(', ')}`)));
			store.add(suggestModel.onDidCancel(e => {
				if (!e.retrigger) {
					transcript.push(`${editor.getValue()}: closed`);
				}
			}));
			for (const key of keys) {
				if (key === 'Backspace') {
					editor.runCommand(CoreEditingCommands.DeleteLeft, null);
				} else if (key === 'Left') {
					editor.runCommand(CoreNavigationCommands.CursorLeft, null);
				} else if (key === 'Right') {
					editor.runCommand(CoreNavigationCommands.CursorRight, null);
				} else if (key === 'Escape') {
					suggestModel.cancel();
				} else if (key === 'TurnOffReopenOnDelete') {
					editor.updateOptions({ suggest: { reopenOnDelete: false } });
				} else {
					editor.trigger('keyboard', Handler.Type, { text: key });
				}
				await timeout(0);
			}
			return transcript;
		} finally {
			store.dispose();
			suggestModel.dispose();
			editor.dispose();
		}
	}

	test('reopenOnDelete brings back suggestions on Backspace', async function () {
		disposables.add(registry.register({ scheme: 'test' }, mentionSupport));

		const transcripts: Record<string, string[]> = {};
		for (const reopenOnDelete of [false, true]) {
			transcripts[`trigger character, reopenOnDelete: ${reopenOnDelete}`] = await recordSuggestions({ quickSuggestions: false, suggest: { reopenOnDelete } }, ['@', 'i', 'q', 'Backspace', 'Backspace']);
			transcripts[`quick suggest, reopenOnDelete: ${reopenOnDelete}`] = await recordSuggestions({ quickSuggestions: true, quickSuggestionsDelay: 0, suggest: { reopenOnDelete } }, ['i', 'q', 'Backspace']);
		}

		assert.deepStrictEqual(transcripts, {
			'trigger character, reopenOnDelete: false': ['@: abc, index', '@i: index', '@iq: closed'],
			'quick suggest, reopenOnDelete: false': ['i: index', 'iq: closed'],
			// Backspace after nothing matched does what it does while suggestions show, and Backspace
			// back to the trigger character retriggers it rather than closing suggestions
			'trigger character, reopenOnDelete: true': ['@: abc, index', '@i: index', '@iq: closed', '@i: index', '@: abc, index'],
			'quick suggest, reopenOnDelete: true': ['i: index', 'iq: closed', 'i: index'],
		});
	});

	test('reopenOnDelete does not bring back suggestions after Escape, cursor keys, typing past the text, or turning it off', async function () {
		disposables.add(registry.register({ scheme: 'test' }, mentionSupport));

		const options: IEditorOptions = { quickSuggestions: false, suggest: { reopenOnDelete: true } };
		assert.deepStrictEqual({
			escape: await recordSuggestions(options, ['@', 'i', 'Escape', 'Backspace']),
			cursorKeys: await recordSuggestions(options, ['@', 'i', 'q', 'Left', 'Right', 'Backspace']),
			typedPast: await recordSuggestions(options, ['@', 'q', ' ', 'a', 'b', 'Backspace']),
			cursorKeyBackToTriggerCharacter: await recordSuggestions(options, ['@', 'i', 'Left']),
			turnedOff: await recordSuggestions(options, ['@', 'i', 'q', 'TurnOffReopenOnDelete', 'Backspace']),
		}, {
			escape: ['@: abc, index', '@i: index', '@i: closed'],
			cursorKeys: ['@: abc, index', '@i: index', '@iq: closed'],
			typedPast: ['@: abc, index', '@q: closed'],
			cursorKeyBackToTriggerCharacter: ['@: abc, index', '@i: index', '@i: closed'],
			turnedOff: ['@: abc, index', '@i: index', '@iq: closed'],
		});
	});

	test('reopenOnDelete brings back only suggestions that showed, from the providers that they came from', async function () {
		// Trigger characters with nothing to suggest in plain text, such as the space of the agent host's
		// commands, and a provider of words without trigger characters, such as the word-based one
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: [' ', '.'],
			provideCompletionItems(): CompletionList {
				return { suggestions: [] };
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			provideCompletionItems(doc, pos): CompletionList {
				return { suggestions: ['these', 'item'].map(label => ({ label, kind: CompletionItemKind.Text, insertText: label, range: getDefaultSuggestRange(doc, pos) })) };
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, mentionSupport));

		const options: IEditorOptions = { quickSuggestions: false, suggest: { reopenOnDelete: true } };
		assert.deepStrictEqual({
			space: await recordSuggestions(options, ['t', 'e', 'x', 't', ' ', 'Backspace', 'Backspace', 'Backspace']),
			period: await recordSuggestions(options, ['t', 'e', 'x', 't', '.', 'Backspace', 'Backspace', 'Backspace']),
			typoOfTwoCharacters: await recordSuggestions(options, ['@', 'i', 'q', 'x', 'Backspace', 'Backspace']),
		}, {
			space: ['text : closed'],
			period: ['text.: closed'],
			// the first Backspace finds nothing either, and the word provider never joins the mentions
			typoOfTwoCharacters: ['@: abc, index', '@i: index', '@iq: closed', '@iq: closed', '@i: index'],
		});
	});

	test('reopenOnDelete brings back suggestions that another trigger character added to', async function () {
		// `foo.bar` still matches after typing `.`, so it keeps showing while `.` adds the suggestions of another provider
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['@'],
			provideCompletionItems(doc, pos): CompletionList {
				return { suggestions: [{ label: 'foo.bar', kind: CompletionItemKind.Property, insertText: 'foo.bar', range: getDefaultSuggestRange(doc, pos) }] };
			}
		}));
		disposables.add(registry.register({ scheme: 'test' }, {
			_debugDisplayName: 'test',
			triggerCharacters: ['.'],
			provideCompletionItems(doc, pos): CompletionList {
				return { suggestions: [{ label: 'bar', kind: CompletionItemKind.Property, insertText: 'bar', range: getDefaultSuggestRange(doc, pos) }] };
			}
		}));

		assert.deepStrictEqual(
			await recordSuggestions({ quickSuggestions: false, suggest: { reopenOnDelete: true } }, ['@', 'f', '.', 'b', 'q', 'Backspace']),
			['@: foo.bar', '@f: foo.bar', '@f.: foo.bar', '@f.: foo.bar, bar', '@f.b: foo.bar, bar', '@f.bq: closed', '@f.b: bar, foo.bar']
		);
	});
});

suite('SuggestModel - offWhenInlineCompletions with InlineCompletionsController', function () {

	ensureNoDisposablesAreLeakedInTestSuite();

	const completionProvider: CompletionItemProvider = {
		_debugDisplayName: 'test',
		provideCompletionItems(doc, pos): CompletionList {
			const wordUntil = doc.getWordUntilPosition(pos);
			return {
				incomplete: false,
				suggestions: [{
					label: doc.getWordUntilPosition(pos).word,
					kind: CompletionItemKind.Property,
					insertText: 'foofoo',
					range: new Range(pos.lineNumber, wordUntil.startColumn, pos.lineNumber, wordUntil.endColumn)
				}]
			};
		}
	};

	async function withSuggestModelAndInlineCompletions(
		text: string,
		inlineProvider: InlineCompletionsProvider,
		callback: (suggestModel: SuggestModel, editor: ITestCodeEditor) => Promise<void>,
	): Promise<void> {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const disposableStore = new DisposableStore();
			try {
				const languageFeaturesService = new LanguageFeaturesService();
				disposableStore.add(languageFeaturesService.completionProvider.register({ pattern: '**' }, completionProvider));
				disposableStore.add(languageFeaturesService.inlineCompletionsProvider.register({ pattern: '**' }, inlineProvider));

				const serviceCollection = new ServiceCollection(
					[ILanguageFeaturesService, languageFeaturesService],
					[ITelemetryService, NullTelemetryService],
					[ILogService, new NullLogService()],
					[IStorageService, disposableStore.add(new InMemoryStorageService())],
					[IKeybindingService, new MockKeybindingService()],
					[IEditorWorkerService, new class extends mock<IEditorWorkerService>() {
						override computeWordRanges() {
							return Promise.resolve({});
						}
					}],
					[ISuggestMemoryService, new class extends mock<ISuggestMemoryService>() {
						override memorize(): void { }
						override select(): number { return 0; }
					}],
					[IMenuService, new class extends mock<IMenuService>() {
						override createMenu() {
							return new class extends mock<IMenu>() {
								override onDidChange = Event.None;
								override dispose() { }
							};
						}
					}],
					[ILabelService, new class extends mock<ILabelService>() { }],
					[IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() { }],
					[IEnvironmentService, new class extends mock<IEnvironmentService>() {
						override isBuilt: boolean = true;
						override isExtensionDevelopment: boolean = false;
					}],
					[IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() {
						override async playSignal() { }
						override isSoundEnabled() { return false; }
					}],
					[IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
						override onDidChangeDefaultAccount = Event.None;
						override getDefaultAccount = async () => null;
						override setDefaultAccountProvider = () => { };
					}],
				);

				await withAsyncTestCodeEditor(text, { serviceCollection }, async (editor, _editorViewModel, instantiationService) => {
					instantiationService.stubInstance(InlineSuggestionsView, {
						dispose: () => { }
					});
					editor.registerAndInstantiateContribution(SnippetController2.ID, SnippetController2);
					editor.registerAndInstantiateContribution(InlineCompletionsController.ID, InlineCompletionsController);

					editor.hasWidgetFocus = () => true;
					editor.updateOptions({
						quickSuggestions: { comments: 'off', strings: 'off', other: 'offWhenInlineCompletions' },
					});

					const suggestModel = disposableStore.add(
						editor.invokeWithinContext(accessor => accessor.get(IInstantiationService).createInstance(SuggestModel, editor))
					);

					await callback(suggestModel, editor);
				});
			} finally {
				disposableStore.dispose();
				ModifierKeyEmitter.disposeInstance();
			}
		});
	}

	test('suppresses quick suggest when inline completions are showing ghost text', async function () {
		const inlineProvider: InlineCompletionsProvider = {
			provideInlineCompletions: (model, pos) => {
				// Return a completion that extends the current word - must be visible at cursor
				const word = model.getWordAtPosition(pos);
				if (!word) { return { items: [] }; }
				return {
					items: [{
						insertText: word.word + 'Suffix',
						range: new Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn),
					}]
				};
			},
			disposeInlineCompletions: () => { }
		};

		await withSuggestModelAndInlineCompletions('abc def', inlineProvider, async (suggestModel, editor) => {
			let didSuggest = false;
			const sub = suggestModel.onDidSuggest(() => { didSuggest = true; });

			editor.setPosition({ lineNumber: 1, column: 4 });
			editor.trigger('keyboard', Handler.Type, { text: 'd' });

			await timeout(200);

			sub.dispose();
			assert.strictEqual(didSuggest, false, 'Quick suggestions should have been suppressed when inline completions are showing');
		});
	});

	test('allows quick suggest when inline completions resolve with no results', async function () {
		const inlineProvider: InlineCompletionsProvider = {
			provideInlineCompletions: () => ({ items: [] }),
			disposeInlineCompletions: () => { }
		};

		await withSuggestModelAndInlineCompletions('abc def', inlineProvider, async (suggestModel, editor) => {
			let didSuggest = false;
			const sub = suggestModel.onDidSuggest(e => {
				didSuggest = true;
				assert.strictEqual(e.triggerOptions.auto, true);
			});

			editor.setPosition({ lineNumber: 1, column: 4 });
			editor.trigger('keyboard', Handler.Type, { text: 'd' });

			await timeout(200);

			sub.dispose();
			assert.strictEqual(didSuggest, true, 'Quick suggestions should have been triggered after inline completions resolved empty');
		});
	});

	test('allows quick suggest when inlineSuggest is disabled even with provider', async function () {
		const inlineProvider: InlineCompletionsProvider = {
			provideInlineCompletions: (model, pos) => {
				const word = model.getWordAtPosition(pos);
				if (!word) { return { items: [] }; }
				return {
					items: [{
						insertText: word.word + 'Suffix',
						range: new Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn),
					}]
				};
			},
			disposeInlineCompletions: () => { }
		};

		await withSuggestModelAndInlineCompletions('abc def', inlineProvider, async (suggestModel, editor) => {
			editor.updateOptions({ inlineSuggest: { enabled: false } });

			let didSuggest = false;
			const sub = suggestModel.onDidSuggest(e => {
				didSuggest = true;
				assert.strictEqual(e.triggerOptions.auto, true);
			});

			editor.setPosition({ lineNumber: 1, column: 4 });
			editor.trigger('keyboard', Handler.Type, { text: 'd' });

			await timeout(200);

			sub.dispose();
			assert.strictEqual(didSuggest, true, 'Quick suggestions should have been triggered when inlineSuggest is disabled');
		});
	});

	test('does not trigger after the inline model is disposed mid-wait (e.g., readonly toggled)', async function () {
		// Provider that only resolves when its cancellation token fires. This keeps the
		// wait in the loading state until either the inline model is disposed
		// (cancelling the token) or the 750ms timeout fires.
		const inlineProvider: InlineCompletionsProvider = {
			provideInlineCompletions: (_model, _pos, _ctx, token) => new Promise(resolve => {
				const d = token.onCancellationRequested(() => {
					d.dispose();
					resolve({ items: [] });
				});
			}),
			disposeInlineCompletions: () => { }
		};

		await withSuggestModelAndInlineCompletions('abc def', inlineProvider, async (suggestModel, editor) => {
			let didSuggest = false;
			const sub = suggestModel.onDidSuggest(() => { didSuggest = true; });

			editor.setPosition({ lineNumber: 1, column: 4 });
			editor.trigger('keyboard', Handler.Type, { text: 'd' });

			// Let _waitForInlineCompletionsAndTrigger be scheduled and set up.
			await timeout(50);

			// Toggling readonly causes the controller's `model` derivedDisposable to
			// recompute and dispose the InlineCompletionsModel. SuggestModel does NOT
			// cancel on configuration change, so without binding the wait to the
			// model's lifetime, the 750ms timeout would still fire and call
			// `this.trigger({ auto: true })` (and `stop()` on the disposed model).
			editor.updateOptions({ readOnly: true });

			// Advance past the 750ms timeout window.
			await timeout(1000);

			sub.dispose();
			assert.strictEqual(didSuggest, false,
				'Quick suggest should not fire after the inline model is disposed mid-wait');
		});
	});
});
