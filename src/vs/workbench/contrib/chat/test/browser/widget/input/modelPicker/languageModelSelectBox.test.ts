/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../../../../platform/extensions/common/extensions.js';
import { IUpdateService, StateType } from '../../../../../../../../platform/update/common/update.js';
import { workbenchInstantiationService } from '../../../../../../../test/browser/workbenchTestServices.js';
import { LanguageModelSelectBox } from '../../../../../browser/widget/input/modelPicker/languageModelSelectBox.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, IModelConfigurationAccess } from '../../../../../common/languageModels.js';
import { NullLanguageModelsService } from '../../../../common/languageModels.js';

suite('LanguageModelSelectBox', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function model(identifier: string, name: string, configurationSchema?: ILanguageModelChatMetadata['configurationSchema']): ILanguageModelChatMetadataAndIdentifier {
		return {
			identifier,
			metadata: {
				extension: new ExtensionIdentifier('test.models'), id: identifier, name, vendor: 'test', version: '1', family: identifier,
				maxInputTokens: 0, maxOutputTokens: 0, isDefaultForLocation: {}, isUserSelectable: true, configurationSchema,
			},
		};
	}

	const opus = model('opus', 'Opus', {
		properties: {
			reasoningEffort: { type: 'string', group: 'navigation', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'high' },
			contextSize: { type: 'number', group: 'tokens', enum: [200_000, 1_000_000], default: 200_000 },
		},
	});
	const haiku = model('haiku', 'Haiku');
	const sonnet = model('sonnet', 'Sonnet', {
		properties: { reasoningEffort: { type: 'string', group: 'navigation', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'high' } },
	});

	/** The user's own settings for each model, which report a change as a change to the models. */
	class UserSettings extends NullLanguageModelsService {
		private readonly _onDidChangeLanguageModels = store.add(new Emitter<string>());
		override readonly onDidChangeLanguageModels = this._onDidChangeLanguageModels.event;
		private readonly _values = new Map<string, Record<string, unknown>>();
		constructor(private readonly _models: readonly ILanguageModelChatMetadataAndIdentifier[]) { super(); }
		override getLanguageModelIds() { return this._models.map(candidate => candidate.identifier); }
		override lookupLanguageModel(identifier: string) { return this._models.find(candidate => candidate.identifier === identifier)?.metadata; }
		override getModelConfiguration(identifier: string) { return this._values.get(identifier); }
		override async setModelConfiguration(identifier: string, values: Record<string, unknown>) {
			this._values.set(identifier, { ...this._values.get(identifier), ...values });
			this._onDidChangeLanguageModels.fire('test');
		}
	}

	/** A host keeping models' settings of its own, as an editor of a file does. */
	class HostConfiguration implements IModelConfigurationAccess {
		private readonly _onDidChange = store.add(new Emitter<readonly string[]>());
		readonly onDidChange = this._onDidChange.event;
		readonly values = new Map<string, Record<string, unknown>>();
		getModelConfiguration(identifier: string) { return this.values.get(identifier); }
		async setModelConfiguration(identifier: string, values: Record<string, unknown>) {
			this.values.set(identifier, { ...this.values.get(identifier), ...values });
			this._onDidChange.fire([identifier]);
		}
		getModelConfigurationActions() { return []; }
	}

	function createPicker(options: { models: ILanguageModelChatMetadataAndIdentifier[]; selected?: ILanguageModelChatMetadataAndIdentifier; userSettings?: boolean }) {
		const container = DOM.append(mainWindow.document.body, DOM.$('div'));
		container.style.width = '400px';
		store.add({ dispose: () => container.remove() });
		const instantiationService = workbenchInstantiationService(undefined, store);
		const userSettings = new UserSettings(options.models);
		instantiationService.stub(ILanguageModelsService, userSettings);
		instantiationService.stub(IUpdateService, { state: { type: StateType.Uninitialized } });
		const selectedModel = observableValue<ILanguageModelChatMetadataAndIdentifier | undefined>('selectedModel', options.selected);
		const configuration = new HostConfiguration();
		const picker = store.add(instantiationService.createInstance(LanguageModelSelectBox, container, {
			models: observableValue('models', options.models),
			selectedModel,
			modelConfiguration: options.userSettings ? undefined : configuration,
			ariaLabel: 'Model for reviews',
		}));
		const element = picker.element;
		const button = element.querySelector<HTMLElement>('.language-model-select-box-button')!;
		const settings = element.querySelector<HTMLElement>('.language-model-select-box-settings')!;
		/** The field as it reads: the model, and its settings when it has any. */
		const shown = () => ({
			model: element.querySelector('.language-model-select-box-model')!.textContent,
			aria: button.getAttribute('aria-label'),
			settings: settings.hidden ? undefined : settings.textContent,
		});
		const details = (name: string) => mainWindow.document.querySelector<HTMLElement>(`[role="button"][aria-label^="${name} Details"]`)!;
		const chooseInCard = (label: string) => [...mainWindow.document.querySelectorAll<HTMLElement>('.chat-model-card [role="radio"]')].find(choice => choice.textContent === label)!.click();
		return { picker, selectedModel, configuration, userSettings, button, shown, details, chooseInCard };
	}

	test('shows the chosen model with its settings, kept by the host, and says when none is chosen', async () => {
		const { selectedModel, configuration, shown } = createPicker({ models: [opus, haiku], selected: opus });
		const defaults = shown();
		await configuration.setModelConfiguration('opus', { reasoningEffort: 'low', contextSize: 1_000_000 });
		const changed = shown();
		selectedModel.set(haiku, undefined);
		const withoutSettings = shown();
		selectedModel.set(undefined, undefined);
		assert.deepStrictEqual({ defaults, changed, withoutSettings, none: shown(), noModels: createPicker({ models: [] }).shown() }, {
			defaults: { model: 'Opus', aria: 'Model for reviews: Opus, Effort Level: High, Context: 200K', settings: 'High \u00b7 200K' },
			changed: { model: 'Opus', aria: 'Model for reviews: Opus, Effort Level: Low, Context: 1M', settings: 'Low \u00b7 1M' },
			withoutSettings: { model: 'Haiku', aria: 'Model for reviews: Haiku', settings: undefined },
			none: { model: 'Choose a Model', aria: 'Model for reviews: Choose a Model', settings: undefined },
			noModels: { model: 'No models available', aria: 'Model for reviews: No models available', settings: undefined },
		});
	});

	test('a model\'s details in the picker change its settings where the host keeps them, and the field says the picker is open until it closes', async () => {
		const { configuration, button, shown } = createPicker({ models: [opus, haiku], selected: opus });
		button.click();
		const expanded = button.getAttribute('aria-expanded');
		mainWindow.document.querySelector<HTMLElement>('[role="button"][aria-label^="Opus Details"]')!.click();
		const card = mainWindow.document.querySelector('.chat-model-card')!;
		const changed = Event.toPromise(configuration.onDidChange);
		[...card.querySelectorAll<HTMLElement>('[role="radio"]')].find(choice => choice.textContent === 'Low')!.click();
		await changed;
		const popup = card.closest('.context-view') ?? mainWindow.document.body;
		(popup.querySelector('.monaco-list') ?? card).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ expanded, kept: configuration.values.get('opus'), shown: shown().settings, closed: button.getAttribute('aria-expanded'), card: !!mainWindow.document.querySelector('.chat-model-card') }, {
			expanded: 'true',
			kept: { reasoningEffort: 'low' },
			shown: 'Low \u00b7 200K',
			closed: 'false',
			card: false,
		});
	});

	test('reports a model chosen in the list, and leaves showing it to the host', () => {
		const { picker, button, shown } = createPicker({ models: [opus, haiku], selected: opus });
		const chosen: { id: string; source: string }[] = [];
		store.add(picker.onDidSelectModel(event => chosen.push({ id: event.model.identifier, source: event.source })));
		button.click();
		const row = [...mainWindow.document.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.textContent?.startsWith('Haiku'))!;
		row.click();
		assert.deepStrictEqual({ chosen, shown: shown().model }, { chosen: [{ id: 'haiku', source: 'user' }], shown: 'Opus' });
	});

	test('closing the list with Escape returns focus to the field', () => {
		const { button } = createPicker({ models: [opus, haiku], selected: opus });
		button.focus();
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const opened = button.getAttribute('aria-expanded');
		const inList = mainWindow.document.activeElement !== button;
		mainWindow.document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ opened, inList, closed: button.getAttribute('aria-expanded'), focused: mainWindow.document.activeElement === button }, { opened: 'true', inList: true, closed: 'false', focused: true });
	});

	test('the open list follows a change to the user\'s own settings made elsewhere', async () => {
		const { userSettings, button, shown, details } = createPicker({ models: [opus, haiku], selected: opus, userSettings: true });
		button.click();
		const before = details('Opus').textContent;
		await userSettings.setModelConfiguration('opus', { reasoningEffort: 'low' });
		assert.deepStrictEqual({ before, list: details('Opus').textContent, field: shown().settings }, { before: 'High \u00b7 200K', list: 'Low \u00b7 200K', field: 'Low \u00b7 200K' });
	});

	test('a host that keeps its model is still told of each later choice', async () => {
		const { picker, button, shown, details, chooseInCard } = createPicker({ models: [opus, sonnet], selected: opus });
		const chosen: { id: string; source: string }[] = [];
		store.add(picker.onDidSelectModel(event => chosen.push({ id: event.model.identifier, source: event.source })));
		button.click();
		details('Sonnet').click();
		for (const effort of ['Low', 'High']) {
			const told = Event.toPromise(picker.onDidSelectModel);
			chooseInCard(effort);
			await told;
		}
		assert.deepStrictEqual({ chosen, shown: shown().model }, { chosen: [{ id: 'sonnet', source: 'user' }, { id: 'sonnet', source: 'user' }], shown: 'Opus' });
	});

	test('leaves Escape to the form around it, without losing focus, while the list is closed', () => {
		const { picker, button } = createPicker({ models: [opus], selected: opus });
		let received = 0;
		store.add(DOM.addDisposableListener(picker.element.parentElement!, 'keydown', () => received++));
		button.focus();
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ received, focused: mainWindow.document.activeElement === button }, { received: 1, focused: true });
	});

	test('a disabled field does not open', () => {
		const { picker, button } = createPicker({ models: [opus], selected: opus });
		const press = () => {
			button.click();
			picker.open();
			return button.getAttribute('aria-expanded');
		};
		picker.setEnabled(false);
		const disabled = press();
		picker.setEnabled(true);
		button.click();
		assert.deepStrictEqual({ disabled, enabled: button.getAttribute('aria-expanded') }, { disabled: 'false', enabled: 'true' });
	});

	test('removes its field when disposed', () => {
		const { picker, button } = createPicker({ models: [opus] });
		picker.dispose();
		assert.strictEqual(button.isConnected, false);
	});
});
