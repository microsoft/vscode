/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { ICompositeCodeEditor } from '../../../../../editor/common/editorCommon.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import product from '../../../../../platform/product/common/product.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, ToggleTooltipCommand } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID } from '../../browser/chatStatus/chatStatus.js';
import { InlineSuggestionsStatusBarEntry } from '../../browser/chatStatus/inlineSuggestionsStatusEntry.js';

suite('InlineSuggestionsStatusBarEntry', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		assert.ok(product.defaultChatAgent);
		stub(product, 'defaultChatAgent').value({
			...product.defaultChatAgent,
			completionsEnablementSetting: 'github.copilot.enable',
		});
	});

	teardown(() => restore());

	function createEntry(opts: { entryPoint?: string; completionsEnablement?: Record<string, boolean>; languageId?: string; snoozed?: boolean; sentiment?: IChatSentiment; entitlement?: ChatEntitlement; editorService?: IEditorService; configurationService?: TestConfigurationService }) {
		const configurationService = opts.configurationService ?? new TestConfigurationService({
			[ChatConfiguration.CopilotEntryPoint]: opts.entryPoint ?? 'accountsPanel',
			'github.copilot.enable': opts.completionsEnablement ?? { '*': true },
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override readonly sentiment = opts.sentiment ?? { completed: true };
			override readonly entitlement = opts.entitlement ?? ChatEntitlement.Pro;
			override readonly onDidChangeSentiment = Event.None;
			override readonly onDidChangeEntitlement = Event.None;
		}());
		instantiationService.stub(IEditorService, opts.editorService ?? new class extends mock<IEditorService>() {
			override readonly activeTextEditorLanguageId = opts.languageId;
			override readonly activeTextEditorControl = undefined;
			override readonly onDidActiveEditorChange = Event.None;
		}());
		instantiationService.stub(IInlineCompletionsService, new class extends mock<IInlineCompletionsService>() {
			override readonly onDidChangeIsSnoozing = Event.None;
			override isSnoozing(): boolean {
				return opts.snoozed ?? false;
			}
		}());
		const statusbar = {
			id: undefined as string | undefined,
			current: undefined as IStatusbarEntry | undefined,
			addEntry(entry: IStatusbarEntry, id: string): IStatusbarEntryAccessor {
				statusbar.id = id;
				statusbar.current = entry;
				return { update: (e: IStatusbarEntry) => { statusbar.current = e; }, dispose: () => { statusbar.current = undefined; } };
			}
		};
		instantiationService.stub(IStatusbarService, statusbar);
		store.add(instantiationService.createInstance(InlineSuggestionsStatusBarEntry));
		return statusbar;
	}

	function describe(statusbar: ReturnType<typeof createEntry>) {
		return statusbar.current ? { text: statusbar.current.text, ariaLabel: statusbar.current.ariaLabel } : undefined;
	}

	test('slashes its icon only while inline suggestions are off for the active file', () => {
		const typescriptOff = { '*': true, typescript: false };

		assert.deepStrictEqual({
			on: describe(createEntry({ languageId: 'typescript' })),
			offEverywhere: describe(createEntry({ completionsEnablement: { '*': false }, languageId: 'typescript' })),
			offForThisLanguage: describe(createEntry({ completionsEnablement: typescriptOff, languageId: 'typescript' })),
			offForAnotherLanguage: describe(createEntry({ completionsEnablement: typescriptOff, languageId: 'markdown' })),
			offEverywhereWithoutEditor: describe(createEntry({ completionsEnablement: { '*': false } })),
			snoozed: describe(createEntry({ languageId: 'typescript', snoozed: true })),
		}, {
			on: { text: '$(keyboard-tab-above)', ariaLabel: 'Inline suggestions' },
			offEverywhere: { text: '$(keyboard-tab-above-slash)', ariaLabel: 'Inline suggestions disabled' },
			offForThisLanguage: { text: '$(keyboard-tab-above-slash)', ariaLabel: 'Inline suggestions disabled for typescript' },
			offForAnotherLanguage: { text: '$(keyboard-tab-above)', ariaLabel: 'Inline suggestions' },
			offEverywhereWithoutEditor: { text: '$(keyboard-tab-above-slash)', ariaLabel: 'Inline suggestions disabled' },
			snoozed: { text: '$(keyboard-tab-above)', ariaLabel: 'Inline suggestions snoozed' },
		});
	});

	test('shows only while Copilot\'s plan lives away from the status bar and Copilot is set up', () => {
		const shown = createEntry({});

		assert.deepStrictEqual({
			shown: { id: shown.id, command: shown.current?.command, name: shown.current?.name },
			settingOff: describe(createEntry({ entryPoint: 'statusBar' })),
			aiFeaturesOff: describe(createEntry({ sentiment: { completed: true, hidden: true } })),
			copilotDisabled: describe(createEntry({ sentiment: { completed: true, disabled: true } })),
			signedOut: describe(createEntry({ entitlement: ChatEntitlement.Unknown })),
			notSetUp: describe(createEntry({ sentiment: {} })),
		}, {
			shown: { id: INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID, command: ToggleTooltipCommand, name: 'Inline Suggestions' },
			settingOff: undefined,
			aiFeaturesOff: undefined,
			copilotDisabled: undefined,
			signedOut: undefined,
			notSetUp: undefined,
		});
	});

	test('follows the active cell of a notebook, and nothing while the setting is off', () => {
		const activeEditorChanged = store.add(new Emitter<void>());
		const activeCellChanged = store.add(new Emitter<ICompositeCodeEditor>());
		const notebook = new class extends mock<ICompositeCodeEditor>() {
			override readonly onDidChangeActiveEditor = activeCellChanged.event;
		}();
		const editorService = new class extends mock<IEditorService>() {
			override activeTextEditorLanguageId: string | undefined = 'python';
			override readonly activeTextEditorControl = undefined;
			override readonly activeEditorPane = new class extends mock<IVisibleEditorPane>() {
				override getControl() { return notebook; }
			}();
			override readonly onDidActiveEditorChange = activeEditorChanged.event;
		}();
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.CopilotEntryPoint]: 'statusBar',
			'github.copilot.enable': { '*': true, markdown: false },
		});
		const statusbar = createEntry({ editorService, configurationService });

		const off = { entry: describe(statusbar), listening: activeEditorChanged.hasListeners() };
		configurationService.setUserConfiguration(ChatConfiguration.CopilotEntryPoint, 'activityBar');
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string): boolean {
				return key === ChatConfiguration.CopilotEntryPoint;
			}
		}());
		const pythonCell = describe(statusbar)?.text;
		editorService.activeTextEditorLanguageId = 'markdown';
		activeCellChanged.fire(notebook);

		assert.deepStrictEqual({ off, pythonCell, markdownCell: describe(statusbar)?.text }, {
			off: { entry: undefined, listening: false },
			pythonCell: '$(keyboard-tab-above)',
			markdownCell: '$(keyboard-tab-above-slash)',
		});
	});
});
