/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ObjectTree } from '../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { retry, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { SCMInputWidget } from '../../browser/scmInput.js';
import { SCMViewPane } from '../../browser/scmViewPane.js';
import { ISCMInput, ISCMProvider, ISCMRepository, ISCMService, ISCMViewService, VIEW_PANE_ID } from '../../common/scm.js';
import '../../../../browser/parts/views/media/views.css';
import '../../../modernUI/browser/media/padding.css';

suite('SCM input layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('root controls have symmetric insets without flattening nested controls', async () => {
		const root = append(document.body, $('.monaco-workbench.modern-ui'));
		store.add(toDisposable(() => root.remove()));
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		const container = append(root, $('.scm-view.file-icon-themable-tree'));
		container.style.width = '300px';
		container.style.height = '240px';

		type Element = 'repository' | 'input' | 'button' | 'notice';
		const delegate: IListVirtualDelegate<Element> = {
			getHeight: () => 40,
			getTemplateId: () => 'row'
		};
		const renderer: ITreeRenderer<Element, void, HTMLElement> = {
			templateId: 'row',
			renderTemplate: element => append(element, $('div')),
			renderElement: (node: ITreeNode<Element, void>, _index, element) => {
				element.className = node.element === 'input' ? 'scm-input' : node.element === 'button' ? 'button-container' : node.element === 'notice' ? 'scm-repository-notice-container' : 'repository';
				element.replaceChildren();
				if (node.element !== 'repository') {
					const control = append(element, $('div'));
					control.className = node.element === 'input' ? 'scm-editor' : node.element === 'button' ? 'monaco-button-dropdown' : 'scm-repository-notice';
					control.style.width = '100%';
				}
			},
			disposeTemplate: () => { }
		};
		const tree = store.add(new ObjectTree<Element>('test.scmInputLayout', container, delegate, [renderer], {
			indent: 4,
			accessibilityProvider: { getAriaLabel: element => element, getWidgetAriaLabel: () => 'SCM' },
			twistieAdditionalCssClass: element => element === 'repository' ? undefined : 'force-no-twistie'
		}));
		tree.layout(240, 300);
		const children = [{ element: 'input' as const }, { element: 'button' as const }, { element: 'notice' as const }];
		const insets = () => [...container.querySelectorAll<HTMLElement>('.scm-input, .button-container, .scm-repository-notice-container')].map(element => {
			const row = element.closest('.monaco-list-row')!.getBoundingClientRect();
			const control = element.firstElementChild!.getBoundingClientRect();
			return [control.left - row.left, row.right - control.right];
		});

		tree.setChildren(null, children);
		await retry(() => {
			assert.deepStrictEqual(insets(), [[8, 8], [8, 8], [8, 8]]);
			return Promise.resolve();
		}, 10, 100);
		tree.setChildren(null, [{ element: 'repository', children }]);
		assert.deepStrictEqual(insets(), [[23, 4], [23, 4], [23, 4]]);
	});

	test('resizes the embedded editor when modern UI changes the input width', async () => {
		const root = append(document.body, $('.monaco-workbench.modern-ui'));
		store.add(toDisposable(() => root.remove()));
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		const view = append(root, $('.scm-view'));
		view.style.width = '300px';
		const row = append(view, $('.monaco-list-row'));
		row.setAttribute('aria-level', '1');
		const contents = append(row, $('.monaco-tl-contents'));
		const input = append(contents, $('.scm-input'));
		const { instantiationService, repository } = createRepository();
		instantiationService.stub(ISCMViewService, {});
		const widget = store.add(instantiationService.createInstance(SCMInputWidget, input, root));
		widget.input = repository.input;
		const editor = input.querySelector<HTMLElement>('.monaco-editor')!;
		const box = input.querySelector<HTMLElement>('.scm-editor')!;

		for (const modern of [true, false, true]) {
			root.classList.toggle('modern-ui', modern);
			await retry(() => {
				assert.strictEqual(editor.clientWidth, box.clientWidth);
				return Promise.resolve();
			}, 10, 100);
		}
	});

	test('turns word based suggestions off until the text model is disposed', () => {
		const { config, instantiationService, repository } = createRepository();
		instantiationService.stub(ISCMViewService, {});
		config.setUserConfiguration('editor.wordBasedSuggestions', 'matchingDocuments');
		const updates: unknown[][] = [];
		config.updateValue = async (...args: unknown[]) => { updates.push(args); };
		const widget = store.add(instantiationService.createInstance(SCMInputWidget, $('div'), $('div')));
		const textModel = repository.provider.inputBoxTextModel;

		widget.input = repository.input;
		widget.dispose();
		const whileOpen = [...updates];
		textModel.dispose();

		const off = ['editor.wordBasedSuggestions', 'off', { resource: textModel.uri }, ConfigurationTarget.MEMORY];
		const removed = ['editor.wordBasedSuggestions', undefined, { resource: textModel.uri }, ConfigurationTarget.MEMORY];
		assert.deepStrictEqual({ whileOpen, updates }, { whileOpen: [off], updates: [off, removed] });
	});

	function createRepository() {
		const config = new TestConfigurationService({ 'scm.inputFontFamily': 'default', 'scm.inputFontSize': 14, 'editor.wordBasedSuggestions': 'off' });
		const instantiationService = workbenchInstantiationService({ configurationService: () => config }, store);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const model = store.add(instantiationService.get(IModelService).createModel('', null));
		const onDidChangeResourceGroups = store.add(new Emitter<void>());
		const provider = new class extends mock<ISCMProvider>() {
			override readonly id = 'test';
			override readonly providerId = 'test';
			override readonly rootUri = undefined;
			override readonly inputBoxTextModel = model;
			override readonly commitTemplate = constObservable('');
			override readonly actionButton = constObservable(undefined);
			override readonly groups = [];
			override readonly onDidChangeResourceGroups = onDidChangeResourceGroups.event;
			override readonly onDidChangeResources = Event.None;
		};
		const repository: ISCMRepository = new class extends mock<ISCMRepository>() {
			override readonly id = 'test';
			override readonly provider = provider;
			override get input() { return input; }
		};
		const input = new class extends mock<ISCMInput>() {
			override readonly repository = repository;
			override readonly value = '';
			override readonly placeholder = 'Message';
			override readonly enabled = true;
			override readonly visible = true;
			override readonly onDidChange = Event.None;
			override readonly onDidChangeFocus = Event.None;
			override readonly onDidChangeValidationMessage = Event.None;
			override readonly onDidChangeValidateInput = Event.None;
			override readonly onDidClearValidation = Event.None;
			override readonly onDidChangePlaceholder = Event.None;
			override readonly onDidChangeEnablement = Event.None;
			override readonly onDidChangeVisibility = Event.None;
			override setValue(): void { }
			override validateInput = async () => undefined;
		};
		return { config, instantiationService, repository, onDidChangeResourceGroups };
	}

	async function refreshWithFocusedInput(duringRefresh: (view: SCMViewPane) => void) {
		const { instantiationService, repository, onDidChangeResourceGroups } = createRepository();
		instantiationService.stub(ICommandService, {});
		instantiationService.stub(IViewDescriptorService, { getViewLocationById: () => ViewContainerLocation.Sidebar, onDidChangeLocation: Event.None });
		instantiationService.stub(ISCMService, { repositories: [repository], repositoryCount: 1, onDidAddRepository: Event.None, onDidRemoveRepository: Event.None });
		instantiationService.stub(ISCMViewService, {
			repositories: [repository],
			visibleRepositories: [repository],
			onDidChangeVisibleRepositories: Event.None,
			showStructuralDiff: constObservable(false),
			getRepositoryNotice: () => constObservable(undefined),
			isVisible: () => true,
			focus: () => { }
		});
		const view = store.add(instantiationService.createInstance(class extends SCMViewPane {
			protected override renderHeader(): void { }
		}, { id: VIEW_PANE_ID, title: 'Changes' }));
		append(document.body, view.element);
		store.add(toDisposable(() => view.element.remove()));
		view.render();
		view.headerVisible = false;
		view.orthogonalSize = 300;
		view.layout(240);
		view.setVisible(true);
		view.focus();
		await timeout(0);
		assert.ok(isAncestorOfActiveElement(view.element.querySelector('.scm-input')!));

		onDidChangeResourceGroups.fire();
		await Promise.resolve(); // Start the queued refresh before changing focus.
		duringRefresh(view);
		await timeout(0);
		return view;
	}

	test('does not steal focus from another input during a refresh', async () => {
		const other = append(document.body, $('input'));
		store.add(toDisposable(() => other.remove()));
		await refreshWithFocusedInput(() => other.focus());
		assert.strictEqual(document.activeElement, other);
	});

	test('restores focus when a refresh recycles the input row', async () => {
		const view = await refreshWithFocusedInput(view => {
			view.layout(0);
			view.layout(240);
			assert.strictEqual(document.activeElement, document.body);
		});
		assert.ok(isAncestorOfActiveElement(view.element.querySelector('.scm-input')!));
	});
});
