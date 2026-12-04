/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IBreadcrumbsService } from '../../../../browser/parts/editor/breadcrumbs.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorMatches, EditorMatchRuleSource, IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { TestFileEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ISpotlightPayload } from '../../../onboarding/browser/spotlight/spotlightTypes.js';
import { onboardingScenarioRegistry } from '../../../onboarding/common/onboardingRegistry.js';
import { IOnboardingScenarioService } from '../../../onboarding/common/onboardingScenarioService.js';
import { MarkdownEditorPromotion } from '../../browser/markdownEditorPromotion.js';

suite('Markdown Editor promotion accessibility', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('screen-reader mode suppresses both nudges, ends a shown nudge, and prevents Try Editor', async () => {
		const activation = store.add(new Emitter<void>());
		const accessibilityChanged = store.add(new Emitter<void>());
		let screenReader = true;
		let active: EditorInput = store.add(new TestFileEditorInput(URI.file('/promotion.md'), DEFAULT_EDITOR_ASSOCIATION.id));
		const configurationService = new TestConfigurationService({
			'onboarding.developerMode': { 'markdownEditor.nudge.textEditor': true, 'markdownEditor.nudge.preview': true },
		});
		const instantiation = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		const modelService = instantiation.get(IModelService);
		store.add(modelService.createModel('# Test', { languageId: 'markdown', onDidChange: Event.None }, active.resource));
		const group = upcastPartial<IEditorGroup>({ get activeEditor() { return active; }, id: 1 });
		instantiation.stub(IEditorService, {
			get activeEditor() { return active; },
			onDidActiveEditorChange: activation.event,
			onDidVisibleEditorsChange: Event.None,
		});
		instantiation.stub(IEditorGroupsService, { activeGroup: group, groups: [group], onDidChangeActiveGroup: Event.None });
		instantiation.stub(IAccessibilityService, {
			isScreenReaderOptimized: () => screenReader,
			onDidChangeScreenReaderOptimized: accessibilityChanged.event,
		});
		instantiation.stub(IBreadcrumbsService, {
			onDidChangeEditorTypeControl: Event.None,
			getEditorTypeControl: () => ({ element: mainWindow.document.createElement('button'), onDidOpen: Event.None }),
		});
		const rules = [DEFAULT_EDITOR_ASSOCIATION.id, 'vscode.markdown.editor', 'vscode.markdown.preview.editor'].map(id => ({
			editor: { id, label: id, priority: { editor: RegisteredEditorPriority.option, diff: RegisteredEditorPriority.option, merge: RegisteredEditorPriority.option } },
			priority: RegisteredEditorPriority.option,
			source: EditorMatchRuleSource.EditorRegistration as const,
			globPattern: '*.md',
			associationPattern: '*.md',
		}));
		instantiation.stub(IEditorResolverService, {
			onDidChangeEditorRegistrations: Event.None,
			getEditorMatches: () => new EditorMatches(rules, 0, 0, false),
			setDefaultEditor: () => assert.fail('Screen-reader mode must not set the default editor'),
		});
		instantiation.stub(ICommandService, { executeCommand: async () => assert.fail('Screen-reader mode must not reopen the editor') });
		instantiation.stub(IOnboardingScenarioService, { onDidReachWouldShow: Event.None });
		store.add(instantiation.createInstance(MarkdownEditorPromotion));

		for (const kind of ['textEditor', 'preview']) {
			active = store.add(new TestFileEditorInput(active.resource!, kind === 'textEditor' ? DEFAULT_EDITOR_ASSOCIATION.id : 'vscode.markdown.preview.editor'));
			activation.fire();
			const scenario = onboardingScenarioRegistry.getScenario(`markdownEditor.nudge.${kind}`);
			assert.ok(scenario && scenario.trigger.kind === 'observable');
			assert.strictEqual(scenario.trigger.signal.get(), false);
			screenReader = false;
			accessibilityChanged.fire();
			assert.strictEqual(scenario.trigger.signal.get(), true);
			const step = (scenario.presentation.payload as ISpotlightPayload).steps[0];
			step.onBeforeShow?.();
			screenReader = true;
			accessibilityChanged.fire();
			assert.strictEqual(scenario.trigger.signal.get(), false);
			assert.strictEqual(instantiation.get(IContextKeyService).getContextKeyValue('markdownEditorNudgeOutdated'), true);
			await step.primaryAction?.run(CancellationToken.None);
		}
	});

	test('Try Editor requests edit mode for textEditor nudge, not for preview nudge', async () => {
		const activation = store.add(new Emitter<void>());
		let active: EditorInput = store.add(new TestFileEditorInput(URI.file('/promotion.md'), DEFAULT_EDITOR_ASSOCIATION.id));
		const configurationService = new TestConfigurationService({
			'onboarding.developerMode': { 'markdownEditor.nudge.textEditor': true, 'markdownEditor.nudge.preview': true },
		});
		const instantiation = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		const modelService = instantiation.get(IModelService);
		store.add(modelService.createModel('# Test', { languageId: 'markdown', onDidChange: Event.None }, active.resource));
		const group = upcastPartial<IEditorGroup>({
			get activeEditor() { return active; },
			id: 1,
			getIndexOfEditor: () => 0,
		});
		instantiation.stub(IEditorService, {
			get activeEditor() { return active; },
			onDidActiveEditorChange: activation.event,
			onDidVisibleEditorsChange: Event.None,
		});
		instantiation.stub(IEditorGroupsService, { activeGroup: group, groups: [group], onDidChangeActiveGroup: Event.None });
		instantiation.stub(IAccessibilityService, {
			isScreenReaderOptimized: () => false,
			onDidChangeScreenReaderOptimized: Event.None,
		});
		instantiation.stub(IBreadcrumbsService, {
			onDidChangeEditorTypeControl: Event.None,
			getEditorTypeControl: () => ({ element: mainWindow.document.createElement('button'), onDidOpen: Event.None }),
		});
		const rules = [DEFAULT_EDITOR_ASSOCIATION.id, 'vscode.markdown.editor', 'vscode.markdown.preview.editor'].map(id => ({
			editor: { id, label: id, priority: { editor: RegisteredEditorPriority.option, diff: RegisteredEditorPriority.option, merge: RegisteredEditorPriority.option } },
			priority: RegisteredEditorPriority.option,
			source: EditorMatchRuleSource.EditorRegistration as const,
			globPattern: '*.md',
			associationPattern: '*.md',
		}));
		instantiation.stub(IEditorResolverService, {
			onDidChangeEditorRegistrations: Event.None,
			getEditorMatches: () => new EditorMatches(rules, 0, 0, false),
			setDefaultEditor: () => { },
		});
		const executedCommands: unknown[][] = [];
		instantiation.stub(ICommandService, {
			executeCommand: async (...args: unknown[]) => {
				executedCommands.push(args);
				return undefined;
			},
		});
		instantiation.stub(IOnboardingScenarioService, { onDidReachWouldShow: Event.None });
		store.add(instantiation.createInstance(MarkdownEditorPromotion));

		for (const kind of ['textEditor', 'preview'] as const) {
			active = store.add(new TestFileEditorInput(active.resource!, kind === 'textEditor' ? DEFAULT_EDITOR_ASSOCIATION.id : 'vscode.markdown.preview.editor'));
			activation.fire();
			const scenario = onboardingScenarioRegistry.getScenario(`markdownEditor.nudge.${kind}`);
			assert.ok(scenario);
			const step = (scenario.presentation.payload as ISpotlightPayload).steps[0];
			step.onBeforeShow?.();
			await step.primaryAction?.run(CancellationToken.None);
		}

		assert.deepStrictEqual(executedCommands, [
			['reopenActiveEditorWith', 'vscode.markdown.editor', { groupId: 1, editorIndex: 0 }, { initialMode: 'edit' }],
			['reopenActiveEditorWith', 'vscode.markdown.editor', { groupId: 1, editorIndex: 0 }],
		]);
	});
});
