/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { Separator } from '../../../../../../base/common/actions.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IConfirmation, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { FileSystemProviderCapabilities, IFileDeleteOptions } from '../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ITextFileService } from '../../../../../services/textfile/common/textfiles.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { ModelRouterFormChangedContext } from '../../../browser/chatManagement/modelRouterForm.js';
import { describeDecisionForTuning, quoteDecisionMessage } from '../../../browser/chatManagement/modelRouterDecisionActions.js';
import type { IModelRouterDecisionTarget } from '../../../browser/chatManagement/modelRoutersEditorInput.js';
import { getModelRouterTuningModel, isModelRouterListed } from '../../../browser/chatManagement/modelRoutersViewModel.js';
import { IModelRouterIconService } from '../../../browser/agentSessions/agentHost/modelRouterIconService.js';
import { ModelRoutersWidget } from '../../../browser/chatManagement/modelRoutersWidget.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { NullLanguageModelsService } from '../../common/languageModels.js';
import { IUpdateService, StateType } from '../../../../../../platform/update/common/update.js';

suite('ModelRoutersWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const harnessId = 'agent-host-copilotcli';

	function model(id: string, name: string, overrides: Partial<ILanguageModelChatMetadata> = {}): ILanguageModelChatMetadata {
		return {
			extension: new ExtensionIdentifier('test.agent-host'),
			id, name, vendor: harnessId, version: '1', family: id,
			maxInputTokens: 0, maxOutputTokens: 0,
			isDefaultForLocation: {},
			targetChatSessionType: harnessId,
			...overrides,
		};
	}

	const models = new Map<string, ILanguageModelChatMetadata>([
		['opus', model('claude-opus', 'Opus', {
			configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'high'], default: 'high' }, contextSize: { enum: [200_000, 1_000_000] } } },
		})],
		['haiku', model('claude-haiku', 'Haiku')],
		['auto', model('auto', 'Auto')],
		['daily', model('model-router:daily-driver', 'Daily Driver', {
			tooltip: 'Opus for features, Haiku for the rest.',
			detailsResource: URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml'),
			modelRouterRoutes: [{ name: 'feature', model: 'Opus', when: 'Building a feature.', effort: 'high' }, { model: 'Haiku', when: 'Quick questions.' }],
			modelRouterSwitching: 'first-turn',
		})],
		['broken', model('model-router:broken', 'broken', {
			// The agent keeps a router's description, and says what it warns about beside it.
			tooltip: 'Broken on purpose.',
			warningText: { modelRouter: 'broken.model-router.yaml has errors: Add `version: 1`.' },
			statusIcon: Codicon.warning,
			detailsResource: URI.file('/home/.agents/model-routers/broken.model-router.yaml'),
			modelRouterRoutes: [],
		})],
		['other-agent', model('model-router:elsewhere', 'Elsewhere', { targetChatSessionType: 'agent-host-claude', modelRouterRoutes: [] })],
	]);

	/** Files that can be moved to a trash, as the ones on disk can. */
	class TrashFileSystemProvider extends InMemoryFileSystemProvider {
		readonly deletions: IFileDeleteOptions[] = [];
		override get capabilities() { return super.capabilities | FileSystemProviderCapabilities.Trash; }
		override async delete(resource: URI, options: IFileDeleteOptions) {
			this.deletions.push(options);
			return super.delete(resource, options);
		}
	}

	/** The agent's Auto, as a host that has Copilot Fusion presents it. The account can run it at two of its levels. */
	const fusion = model('fusion', 'Copilot Fusion', { autoModelFusion: true, configurationSchema: { properties: { tier: { enum: ['balance', 'hydrafusion', 'hydrafusion-max'], enumItemLabels: ['Standard', 'High', 'Max'], enumItemDisabled: [false, false, true] } } } });

	function createWidget(hasUnsavedChanges = false, hasListedModels = true, provider = new InMemoryFileSystemProvider(), remoteAuthority?: string) {
		const container = DOM.append(mainWindow.document.body, DOM.$('div'));
		container.style.width = '900px';
		container.style.height = '600px';
		store.add({ dispose: () => container.remove() });
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(provider)));
		const instantiationService = workbenchInstantiationService({ fileService: () => fileService }, store);
		const onDidListModels = store.add(new Emitter<string>());
		const laterModels = new Map<string, ILanguageModelChatMetadata>();
		const unlisted = new Set<string>();
		/** The agent no longer lists a model, as when a router's file is deleted. */
		const unlistModel = (key: string) => {
			unlisted.add(key);
			onDidListModels.fire(harnessId);
		};
		/** The agent lists its models, with `another` that it did not have before. */
		const listModels = (another?: ILanguageModelChatMetadata) => {
			hasListedModels = true;
			if (another) {
				laterModels.set(another.id, another);
			}
			onDidListModels.fire(harnessId);
		};
		instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
			override readonly onDidChangeLanguageModels = onDidListModels.event;
			override getLanguageModelIds() { return hasListedModels ? [...models.keys(), ...laterModels.keys()].filter(key => !unlisted.has(key)) : []; }
			override lookupLanguageModel(id: string) { return models.get(id) ?? laterModels.get(id); }
		}());
		// The routes' model pickers say whether an update is waiting.
		instantiationService.stub(IUpdateService, { state: { type: StateType.Uninitialized } });
		instantiationService.stub(IModelRouterIconService, new class extends mock<IModelRouterIconService>() {
			override getIcon() { return undefined; }
			override setIcon() { }
		});
		instantiationService.stub(ITextFileService, new class extends mock<ITextFileService>() {
			override isDirty() { return hasUnsavedChanges; }
		}());
		const onDidError = store.add(new Emitter<string>());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override error(message: string) { onDidError.fire(message); }
			override info() { }
		}());
		const onDidShowMenu = store.add(new Emitter<string[]>());
		/** The action the next menu is left with, as a click on it does. */
		let chosen: string | undefined;
		let chosenRun: Promise<unknown> = Promise.resolve();
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate) {
				onDidShowMenu.fire(delegate.getActions().filter(action => action.id !== Separator.ID).map(action => action.label));
				chosenRun = Promise.resolve(delegate.getActions().find(action => action.label === chosen)?.run());
				chosen = undefined;
				delegate.onHide?.(false);
			}
		}());
		/** What a chat started from the page has in its input, which the user sends. */
		const onDidStartChat = store.add(new Emitter<string>());
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(): Promise<T | undefined> { return URI.parse('chat:/new') as T; }
		}());
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override getWidgetBySessionResource() {
				return new class extends mock<IChatWidget>() {
					override setInput(prompt: string) { onDidStartChat.fire(prompt); }
					override focusInput() { }
				}();
			}
		}());
		if (remoteAuthority) {
			instantiationService.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() {
				override readonly remoteAuthority = remoteAuthority;
				override readonly isSessionsWindow = false;
			}());
		}
		const onDidConfirm = store.add(new Emitter<IConfirmation>());
		let confirmed = false;
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(confirmation: IConfirmation) {
				onDidConfirm.fire(confirmation);
				return { confirmed };
			}
		}());
		const widget = store.add(instantiationService.createInstance(ModelRoutersWidget, { beforeNavigate: async () => true, openFile: async () => { } }));
		container.appendChild(widget.element);
		widget.layout(600, 900);
		const rows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].map(row => row.getAttribute('aria-label'));
		const search = (query: string) => {
			const input = container.querySelector<HTMLInputElement>('.model-routers-search-container input')!;
			input.value = query;
			input.dispatchEvent(new InputEvent('input'));
			return rows();
		};
		const button = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(candidate => candidate.textContent === label)!;
		/** The ways to start a router, as a screen reader names them. */
		const starts = () => [...container.querySelectorAll<HTMLElement>('.model-routers-start')];
		const start = (title: string) => starts().find(candidate => candidate.getAttribute('aria-label')?.startsWith(`${title}.`))!;
		const isShown = (selector: string) => container.querySelector<HTMLElement>(selector)!.style.display !== 'none';
		const type = (ariaLabel: string, value: string) => {
			const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${ariaLabel}"]`)!;
			input.value = value;
			// As typing does, the event bubbles.
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		};
		/** Resolves once the widget has changed what it shows so that `condition` holds, as it does after reading a file. */
		const shows = (condition: () => boolean, root: HTMLElement = container) => new Promise<void>(resolve => {
			if (condition()) {
				resolve();
				return;
			}
			const observer = new mainWindow.MutationObserver(() => {
				if (condition()) {
					observer.disconnect();
					resolve();
				}
			});
			observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
		});
		/** A route's model field, and what it reads as. */
		const modelField = (position: number) => {
			const field = container.querySelectorAll('.model-router-form-route')[position - 1].querySelector('.language-model-select-box')!;
			return {
				button: field.querySelector<HTMLElement>('.language-model-select-box-button')!,
				model: field.querySelector('.language-model-select-box-model')!.textContent,
				settings: field.querySelector('.language-model-select-box-settings')!.textContent,
			};
		};
		const modelFields = () => [...container.querySelectorAll('.model-router-form-route')].map((_, index) => modelField(index + 1).model);
		/** The models of the open list. */
		const listedModels = () => [...mainWindow.document.querySelectorAll<HTMLElement>('.action-widget .monaco-list-row')];
		const pickModel = (position: number, name: string) => {
			modelField(position).button.click();
			listedModels().find(row => row.textContent?.startsWith(name))!.click();
		};
		/** Opens the details of a route's model, and reads the effort and context they show. */
		const openDetails = (position: number) => {
			const { button, model, settings } = modelField(position);
			button.click();
			mainWindow.document.querySelector<HTMLElement>(`[role="button"][aria-label^="${model} Details"]`)!.click();
			const card = mainWindow.document.querySelector('.chat-model-card')!;
			return {
				model, settings,
				card: [...card.querySelectorAll('.chat-model-card-section')].filter(section => section.querySelector('[role="radio"]')).map(section => ({
					heading: section.querySelector('.chat-model-card-section-heading')!.textContent,
					choices: [...section.querySelectorAll('[role="radio"]')].map(choice => `${choice.textContent}${choice.getAttribute('aria-checked') === 'true' ? ' (checked)' : ''}`),
				})),
				canReset: !!mainWindow.document.querySelector('[aria-label="Reset to Default"]'),
			};
		};
		/** What the details of a route's model say that its effort is when the route sets none. */
		const describeDefaultEffort = async (position: number) => {
			openDetails(position);
			const label = mainWindow.document.querySelector('.chat-model-card [role="radio"][aria-label^="Default, "]')!.getAttribute('aria-label')!;
			await closeDetails();
			return label;
		};
		const closeDetails = async () => {
			const card = mainWindow.document.querySelector('.chat-model-card')!;
			const popup = card.closest('.context-view') ?? mainWindow.document.body;
			(popup.querySelector('.monaco-list') ?? card).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
			await shows(() => !mainWindow.document.querySelector('.chat-model-card'), mainWindow.document.body);
		};
		const readDetails = async (position: number) => {
			const details = openDetails(position);
			await closeDetails();
			return details;
		};
		/** Chooses a setting in the details of a route's model, and closes them once the route has it, which its field then shows. */
		const chooseSetting = async (position: number, heading: 'Effort Level' | 'Context', label: string) => {
			const { settings } = openDetails(position);
			const section = [...mainWindow.document.querySelectorAll('.chat-model-card .chat-model-card-section')].find(candidate => candidate.querySelector('.chat-model-card-section-heading')?.textContent === heading)!;
			[...section.querySelectorAll<HTMLElement>('[role="radio"]')].find(choice => choice.textContent === label)!.click();
			await shows(() => modelField(position).settings !== settings);
			await closeDetails();
		};
		return { describeDefaultEffort, modelField, modelFields, listedModels, pickModel, readDetails, chooseSetting, widget, container, fileService, rows, search, button, starts, start, isShown, nextChat: () => Event.toPromise(onDidStartChat.event), type, shows, listModels, nextError: () => Event.toPromise(onDidError.event), nextMenu: () => Event.toPromise(onDidShowMenu.event), onDidShowMenu: onDidShowMenu.event, choose: (label: string) => chosen = label, chosenDone: () => chosenRun, unlistModel, nextConfirmation: (answer: boolean) => { confirmed = answer; return Event.toPromise(onDidConfirm.event); }, contextKeyService: instantiationService.get(IContextKeyService) };
	}

	test('lists this agent\'s routers with their routes under the ways to start one, and offers no search while they are few', () => {
		const { container, rows, starts, isShown } = createWidget();
		assert.deepStrictEqual({
			description: container.querySelector('.model-routers-description')!.textContent,
			starts: starts().map(start => start.getAttribute('aria-label')),
			search: isShown('.model-routers-search-container'),
			all: rows(),
		}, {
			description: 'A model router picks the model for each chat from routes you write, such as Claude for building and GPT for reviews. A decision model reads your message and picks the route.',
			starts: [
				// What starts a chat says that nothing is sent, which the page no longer says under the buttons.
				'From Your Recent Chats. The agent reads your recent requests and suggests routes for the work you do. Opens a new chat with /model-router filled in. Nothing is sent until you press Enter.',
				'Describe It. Say which model to use for which kind of work, in your own words. Opens a new chat with /model-router filled in. Nothing is sent until you press Enter.',
				'Start Blank. Write the name and routes yourself.',
			],
			search: false,
			all: [
				'Daily Driver. Opus for features, Haiku for the rest.',
				'feature (fallback). Opus \u00b7 High \u00b7 Building a feature.',
				'Haiku. Quick questions.',
				'broken. Broken on purpose. broken.model-router.yaml has errors: Add `version: 1`.',
			],
		});
	});

	test('the first two ways to start a router fill in a chat with the model router skill for the user to send, and the third opens the form', async () => {
		const { container, start, nextChat } = createWidget();
		const startChat = async (title: string) => {
			const chat = nextChat();
			start(title).click();
			return chat;
		};
		const chats = [await startChat('From Your Recent Chats'), await startChat('Describe It')];
		start('Start Blank').click();
		assert.deepStrictEqual({ chats, form: container.querySelector('.model-router-form-title')?.textContent }, {
			chats: [
				'/model-router Create a router. Look at my recent chats to see what kinds of work I do, and suggest routes for them.',
				'/model-router Create a router: ',
			],
			form: 'New Model Router',
		});
	});

	test('with no routers the ways to start one are the whole page, and a remote agent\'s routers are only started in a chat', () => {
		const { starts, isShown, unlistModel } = createWidget();
		unlistModel('daily');
		unlistModel('broken');
		const remote = createWidget(false, true, undefined, 'ssh-remote+box');
		assert.deepStrictEqual({
			routers: isShown('.model-routers-section'),
			starts: starts().length,
			remoteStarts: remote.starts().map(start => start.getAttribute('aria-label')?.split('.')[0]),
		}, {
			routers: false,
			starts: 3,
			remoteStarts: ['From Your Recent Chats', 'Describe It'],
		});
	});

	test('from four routers up the page offers to search them, by a spaced or dashed query, and keeps a search that is typed in', () => {
		const { search, isShown, listModels, unlistModel } = createWidget();
		for (const name of ['Review', 'Writing']) {
			listModels(model(`model-router:${name.toLowerCase()}`, name, { tooltip: `${name}.`, modelRouterRoutes: [] }));
		}
		const dailyDriver = ['Daily Driver. Opus for features, Haiku for the rest.', 'feature (fallback). Opus \u00b7 High \u00b7 Building a feature.', 'Haiku. Quick questions.'];
		const searches = {
			offered: isShown('.model-routers-search-container'),
			spaced: search('daily driver'),
			dashed: search('daily-driver'),
			route: search('quick questions'),
			none: search('nothing like this'),
			noneSays: isShown('.model-routers-empty'),
		};
		unlistModel('model-router:review');
		unlistModel('model-router:writing');
		const keptWhileTyped = isShown('.model-routers-search-container');
		search('');
		assert.deepStrictEqual({ ...searches, keptWhileTyped, afterClearing: isShown('.model-routers-search-container') }, {
			offered: true, spaced: dailyDriver, dashed: dailyDriver, route: dailyDriver, none: [], noneSays: true,
			keptWhileTyped: true, afterClearing: false,
		});
	});

	test('a router\'s row has a button that edits it with the model router skill\'s ways under its arrow, a remote agent\'s router is edited in a chat, and a route reads across', async () => {
		const { container, fileService, nextMenu, shows } = createWidget();
		await fileService.writeFile(URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml'), VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n'));
		const text = (row: Element, selector: string) => row.querySelector(selector)!.textContent;
		const moreWays = async (name: string) => {
			const menu = nextMenu();
			container.querySelector<HTMLElement>(`[aria-label="More Ways to Edit ${name}"]`)!.click();
			return menu;
		};
		const routers = [...container.querySelectorAll('.model-router-row:not(.model-router-route-row)')].map(row => ({
			name: text(row, '.model-router-row-label'),
			count: text(row, '.model-router-row-count'),
			buttons: [...row.querySelectorAll('.model-router-row-edit .monaco-button')].map(button => button.getAttribute('aria-label')),
		}));
		const routes = [...container.querySelectorAll('.model-router-route-row')].map(row => ['.model-router-route-name .model-router-row-label', '.model-router-route-note', '.model-router-route-when', '.model-router-route-model .model-router-row-label', '.model-router-route-settings'].map(selector => text(row, selector)));
		const menus = [await moreWays('Daily Driver'), await moreWays('broken')];
		container.querySelector<HTMLElement>('[aria-label="Edit Daily Driver..."]')!.click();
		await shows(() => !!container.querySelector('.model-router-form'));

		const remote = createWidget(false, true, undefined, 'ssh-remote+box');
		const remoteButtons = [...remote.container.querySelectorAll<HTMLElement>('.model-router-row-edit .monaco-button')];
		const chat = remote.nextChat();
		remoteButtons[0].click();
		assert.deepStrictEqual({ routers, routes, menus, form: container.querySelector('.model-router-form-title')?.textContent, remoteButtons: remoteButtons.map(button => button.textContent), chat: await chat }, {
			routers: [
				{ name: 'Daily Driver', count: '2 routes', buttons: ['Edit Daily Driver...', 'More Ways to Edit Daily Driver'] },
				{ name: 'broken', count: '', buttons: ['Edit broken...', 'More Ways to Edit broken'] },
			],
			routes: [
				['feature', 'Fallback', 'Building a feature.', 'Opus', 'High'],
				['Haiku', '', 'Quick questions.', '', ''],
			],
			menus: [['Edit with AI...'], ['Edit with AI...', 'Fix with AI']],
			form: 'Edit Model Router',
			// The router the agent warns about has Fix with AI under an arrow.
			remoteButtons: ['Edit with AI...', 'Edit with AI...', ''],
			chat: '/model-router In daily-driver.model-router.yaml, ',
		});
	});

	test('Route Switching in the form is written to the router\'s file, a router with one route can\'t turn it on, and a row says when it is on', async () => {
		const { container, fileService, button, shows, listModels, rows } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('# Mine\nversion: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n'));
		const checkbox = () => container.querySelector<HTMLElement>('.model-router-form-switching .monaco-custom-toggle')!;
		const field = () => [checkbox().getAttribute('aria-label'), checkbox().getAttribute('aria-checked'), checkbox().getAttribute('aria-disabled'), container.querySelector(`#${checkbox().getAttribute('aria-describedby')}`)!.textContent];
		/** Opens the router in the form, changes route switching and saves. Resolves with the field as it opened, and the file as it was saved. */
		const change = async () => {
			container.querySelector<HTMLElement>('[aria-label="Edit Daily Driver..."]')!.click();
			await shows(() => !!container.querySelector('.model-router-form'));
			const opened = field();
			checkbox().click();
			const written = Event.toPromise(fileService.onDidRunOperation);
			button('Save').click();
			await written;
			await shows(() => !container.querySelector('.model-router-form'));
			return { opened, content: (await fileService.readFile(file)).value.toString() };
		};
		const turnedOn = await change();
		const turnedOff = await change();

		container.querySelector<HTMLElement>('[aria-label="Edit Daily Driver..."]')!.click();
		await shows(() => !!container.querySelector('.model-router-form'));
		container.querySelectorAll<HTMLElement>('.model-router-form-route-actions .action-label')[1].click();
		const oneRoute = field();
		button('Cancel').click();

		// The agent lists a router whose file turns route switching on.
		listModels(model('model-router:team', 'Team', { tooltip: 'Plans on Opus.', modelRouterRoutes: [{ model: 'Opus', when: 'Planning.' }, { model: 'Haiku', when: 'The rest.' }], modelRouterSwitching: 'auto' }));
		assert.deepStrictEqual({
			turnedOn,
			turnedOff,
			oneRoute,
			row: rows().find(row => row?.startsWith('Team')),
			counts: [...container.querySelectorAll('.model-router-row-count')].map(count => count.textContent),
		}, {
			turnedOn: {
				opened: ['Let later messages change the route and model', 'false', 'false', 'When off, a chat keeps the route and model picked for its first message. When on, a message that starts other work moves the chat to the route that fits it, so the model can change from one message to the next. A change of model resets the prompt cache, which may increase cost.'],
				content: '# Mine\nversion: 1\ndescription: d\nswitching: true\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n',
			},
			turnedOff: {
				opened: ['Let later messages change the route and model', 'true', 'false', 'When off, a chat keeps the route and model picked for its first message. When on, a message that starts other work moves the chat to the route that fits it, so the model can change from one message to the next. A change of model resets the prompt cache, which may increase cost.'],
				content: '# Mine\nversion: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n',
			},
			oneRoute: ['Let later messages change the route and model', 'false', 'true', 'A router with one route has nothing to switch between.'],
			row: 'Team. Route switching on. Plans on Opus.',
			counts: ['2 routes', '', '2 routes \u00b7 Route switching on'],
		});
	});

	test('the form writes a new router to the user\'s folder', async () => {
		const { container, fileService, button, type, start, readDetails, chooseSetting, modelField, listedModels } = createWidget();
		start('Start Blank').click();
		// Routes can run on the agent's models, not on ones that route themselves.
		modelField(1).button.click();
		const offered = listedModels().map(row => ['Opus', 'Haiku', 'Auto', 'Daily Driver', 'Elsewhere'].find(name => row.textContent?.startsWith(name))).filter(name => name !== undefined);
		modelField(1).button.click();
		// Without an effort of its own the route runs at the one the router picks.
		const details = await readDetails(1);
		await chooseSetting(1, 'Effort Level', 'Low');
		await chooseSetting(1, 'Context', '1M');
		type('Guidance for route 1', 'Plan first.\nThen run the tests.');
		// A field says what is wrong with it while it has the focus.
		container.querySelector<HTMLElement>('[aria-label="Router name"]')!.focus();
		type('Router name', 'Daily Driver');
		type('Router description', 'Opus for features, Haiku for the rest.');
		// A field says what is wrong with it once it is typed in, and the router can't be created until every field is right.
		const problems = () => ({
			fields: [...container.querySelectorAll('.model-router-form [aria-invalid="true"]')].map(field => field.getAttribute('aria-label')),
			message: [...mainWindow.document.querySelectorAll('.monaco-inputbox-message')].at(-1)?.textContent,
			canCreate: !button('Create').classList.contains('disabled'),
		});
		const taken = problems();
		type('Router name', 'Work Day');
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('Route 1 name', 'Feature');
		type('When to use route 1', 'Building a feature.');
		const incomplete = { fields: problems().fields, canCreate: problems().canCreate };
		type('When to use route 2', 'Quick questions.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Create').click();
		// Typing while the router is written doesn't turn Create back on, which would write it twice.
		type('Router description', 'Opus for features, Haiku for the rest.');
		const canCreateWhileWriting = !button('Create').classList.contains('disabled');
		await written;
		assert.deepStrictEqual({
			offered,
			details,
			taken,
			incomplete,
			canCreateWhileWriting,
			content: (await fileService.readFile(URI.file('/.agents/model-routers/work-day.model-router.yaml'))).value.toString(),
		}, {
			offered: ['Haiku', 'Opus'],
			details: {
				model: 'Opus',
				settings: 'Default \u00b7 200K',
				card: [
					{ heading: 'Effort Level', choices: ['Default (checked)', 'Low', 'High'] },
					{ heading: 'Context', choices: ['200K (checked)', '1M'] },
				],
				canReset: false,
			},
			taken: { fields: ['Router name'], message: 'A router named daily-driver already exists.', canCreate: false },
			incomplete: { fields: [], canCreate: false },
			canCreateWhileWriting: false,
			content: [
				'version: 1',
				'display-name: Work Day',
				'description: Opus for features, Haiku for the rest.',
				'routes:',
				'  - name: feature',
				'    model: claude-opus',
				'    effort: low',
				'    context-size: long',
				'    when: Building a feature.',
				'    guidance: |',
				'      Plan first.',
				'      Then run the tests.',
				'  - model: claude-haiku',
				'    when: Quick questions.',
				'',
			].join('\n'),
		});
	});

	test('a field says what is wrong with it once it is left, and again as routers and routes change', () => {
		const { container, type, unlistModel, listModels, start } = createWidget();
		start('Start Blank').click();
		const invalid = () => [...container.querySelectorAll('.model-router-form [aria-invalid="true"]')].map(field => field.getAttribute('aria-label'));
		// Leaving a field, without depending on the window having the focus, which it need not have where the tests run.
		const leave = (ariaLabel: string) => container.querySelector(`[aria-label="${ariaLabel}"]`)!.dispatchEvent(new FocusEvent('blur'));
		const opened = invalid();
		leave('Router name');
		leave('Router description');
		const left = invalid();
		// The name is taken until the router taking it goes.
		type('Router name', 'Daily Driver');
		unlistModel('daily');
		const freed = invalid();
		// A cleared route keeps its error when the routes are drawn again for a model the agent lists.
		type('When to use route 1', 'Building a feature.');
		type('When to use route 1', '');
		listModels(model('claude-sonnet', 'Sonnet'));
		assert.deepStrictEqual({ opened, left, freed, redrawn: invalid() }, {
			opened: [],
			left: ['Router name', 'Router description'],
			freed: ['Router description'],
			redrawn: ['Router description', 'When to use route 1'],
		});
	});

	test('another model for a route starts its effort and context over, without drawing the route again', async () => {
		const { container, start, modelField, pickModel, chooseSetting } = createWidget();
		start('Start Blank').click();
		const route = container.querySelector('.model-router-form-route')!;
		const elements = [route, route.querySelector('[aria-label="Guidance for route 1"]')!, modelField(1).button];
		const field = () => [modelField(1).model, modelField(1).settings];
		await chooseSetting(1, 'Effort Level', 'Low');
		const changed = field();
		pickModel(1, 'Haiku');
		const haiku = field();
		pickModel(1, 'Opus');
		assert.deepStrictEqual({ changed, haiku, opusAgain: field(), kept: elements.every(element => element.isConnected) }, {
			changed: ['Opus', 'Low \u00b7 200K'],
			haiku: ['Haiku', ''],
			opusAgain: ['Opus', 'Default \u00b7 200K'],
			kept: true,
		});
	});

	test('a route shows the effort it runs at without one of its own, and choosing that leaves the route without one', async () => {
		const { container, fileService, button, shows, readDetails, chooseSetting } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = (routeEffort: string) => `version: 1\ndescription: d\neffort: high\nroutes:\n  - model: claude-opus\n${routeEffort}    when: One.\n  - model: claude-haiku\n    when: Two.\n`;
		await fileService.writeFile(file, VSBuffer.fromString(content('    effort: low\n')));
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		const effort = async () => {
			const { settings, card, canReset } = await readDetails(1);
			return { settings, choices: card[0].choices, canReset };
		};
		const own = await effort();
		await chooseSetting(1, 'Effort Level', 'High');
		const chosen = await effort();
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.deepStrictEqual({ own, chosen, saved: (await fileService.readFile(file)).value.toString() }, {
			own: { settings: 'Low \u00b7 200K', choices: ['Low (checked)', 'High'], canReset: true },
			// The router fixes High for the routes that set none.
			chosen: { settings: 'High \u00b7 200K', choices: ['Low', 'High (checked)'], canReset: false },
			saved: content(''),
		});
	});

	test('a model the agent does not list, such as a family, keeps its settings, can be configured, and can be gone back to', async () => {
		const { container, fileService, button, shows, readDetails, chooseSetting, pickModel, modelField } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = (settings: string) => `version: 1\ndescription: d\nroutes:\n  - model: opus\n${settings}    when: One.\n  - model: claude-haiku\n    when: Two.\n`;
		await fileService.writeFile(file, VSBuffer.fromString(content('    effort: high\n    context-size: long\n')));
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		const field = () => [modelField(1).model, modelField(1).settings];
		const { card } = await readDetails(1);
		const opened = field();
		await chooseSetting(1, 'Effort Level', 'Low');
		await chooseSetting(1, 'Context', 'Default');
		const changed = field();
		const written = Event.toPromise(fileService.onDidRunOperation);
		pickModel(1, 'Haiku');
		const replaced = field();
		pickModel(1, 'opus');
		const goneBackTo = field();
		await chooseSetting(1, 'Effort Level', 'High');
		button('Save').click();
		await written;
		assert.deepStrictEqual({ card, opened, changed, replaced, goneBackTo, saved: (await fileService.readFile(file)).value.toString() }, {
			card: [
				// The efforts of the models that the agent lists.
				{ heading: 'Effort Level', choices: ['Default', 'Low', 'High (checked)'] },
				{ heading: 'Context', choices: ['Default', 'Long (checked)'] },
			],
			opened: ['opus', 'High \u00b7 Long'],
			changed: ['opus', 'Low \u00b7 Default'],
			replaced: ['Haiku', ''],
			goneBackTo: ['opus', 'Default \u00b7 Default'],
			saved: content('    effort: high\n'),
		});
	});

	test('a route can be fixed at its model\'s default effort, and left to the router again', async () => {
		const { container, fileService, button, shows, chooseSetting, modelField } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = (effort: string) => `version: 1\ndescription: d\nroutes:\n  - model: claude-opus\n${effort}    when: One.\n  - model: claude-haiku\n    when: Two.\n`;
		const openForm = async () => {
			container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
			await shows(() => !!container.querySelector('.model-router-form'));
			return modelField(1).settings;
		};
		const save = async () => {
			const written = Event.toPromise(fileService.onDidRunOperation);
			button('Save').click();
			await written;
			await shows(() => !container.querySelector('.model-router-form'));
			return (await fileService.readFile(file)).value.toString();
		};
		await fileService.writeFile(file, VSBuffer.fromString(content('    effort: low\n')));
		await openForm();
		await chooseSetting(1, 'Effort Level', 'High');
		const fixed = await save();
		const reopened = await openForm();
		await chooseSetting(1, 'Effort Level', 'Default');
		assert.deepStrictEqual({ fixed, reopened, automatic: await save() }, { fixed: content('    effort: high\n'), reopened: 'High \u00b7 200K', automatic: content('') });
	});

	test('a larger context that a route asks for on a model without one is shown, and can be taken back', async () => {
		const { container, fileService, button, shows, chooseSetting, modelField, readDetails } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = (context: string) => `version: 1\ndescription: d\nroutes:\n  - model: claude-opus\n    when: One.\n  - model: claude-haiku\n${context}    when: Two.\n`;
		await fileService.writeFile(file, VSBuffer.fromString(content('    context-size: long\n')));
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		const { settings, card } = await readDetails(2);
		await chooseSetting(2, 'Context', 'Default');
		const changed = modelField(2).settings;
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.deepStrictEqual({ settings, card, changed, saved: (await fileService.readFile(file)).value.toString() }, {
			settings: 'Long', card: [{ heading: 'Context', choices: ['Default', 'Long (checked)'] }], changed: 'Default', saved: content(''),
		});
	});

	test('a route can run on an on-device model', () => {
		const { listModels, start, pickModel, modelFields } = createWidget();
		listModels(model('vscode-on-device/example-flash', 'Example Flash'));
		start('Start Blank').click();
		pickModel(1, 'Example Flash');
		assert.deepStrictEqual(modelFields(), ['Example Flash', 'Haiku']);
	});

	test('the form writes a router with one route, which is all a router needs, and says why its only route can\'t be removed', async () => {
		const { container, fileService, button, type, start } = createWidget();
		start('Start Blank').click();
		const removeActions = () => [...container.querySelectorAll<HTMLElement>('.model-router-form-route-actions .action-label')];
		const whileTwoRoutes = removeActions().map(action => action.getAttribute('aria-label'));
		removeActions()[1].click();
		const onlyRoute = removeActions().map(action => [action.getAttribute('aria-disabled'), action.getAttribute('aria-label')]);
		removeActions()[0].click();
		type('Router name', 'Solo');
		type('Router description', 'Opus for everything.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Create').click();
		await written;
		assert.deepStrictEqual({
			whileTwoRoutes,
			onlyRoute,
			content: (await fileService.readFile(URI.file('/.agents/model-routers/solo.model-router.yaml'))).value.toString(),
		}, {
			whileTwoRoutes: ['Remove Route 1', 'Remove Route 2'],
			onlyRoute: [['true', 'Route 1 can\'t be removed: a router needs at least one route']],
			// Nothing is routed, so the route says neither when to use it nor how.
			content: [
				'version: 1',
				'display-name: Solo',
				'description: Opus for everything.',
				'routes:',
				'  - model: claude-opus',
				'',
			].join('\n'),
		});
	});

	test('a router opens in the form from its file, and saving keeps what the form does not show', async () => {
		const { container, fileService, button, type, shows, modelFields } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = (changes: { description: string; when: string; examples?: string }) => [
			'version: 1',
			'display-name: Daily Driver',
			`description: ${changes.description}`,
			'effort: off',
			'switching: auto',
			'guidance: Prefer the cheapest model.',
			'routes:',
			'  - name: feature',
			'    model: [opus, claude-opus]',
			`    when: ${changes.when}`,
			...(changes.examples ? ['    examples:', `      - ${changes.examples}`] : []),
			'  - model: claude-haiku',
			'    context-size: long',
			'    when: Quick questions.',
			'',
		].join('\n');
		await fileService.writeFile(file, VSBuffer.fromString(`# Mine\n${content({ description: 'Opus for features.', when: 'Building a feature.', examples: 'add a setting' })}`));
		const row = container.querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		const shown = {
			title: container.querySelector('.model-router-form-title')!.textContent,
			name: container.querySelector<HTMLInputElement>('[aria-label="Router name"]')!.value,
			// The example requests an earlier version listed are part of `when`.
			when: container.querySelector<HTMLTextAreaElement>('[aria-label="When to use route 1"]')!.value,
			// A model the agent does not list is shown as the file writes it.
			models: modelFields(),
		};
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('When to use route 1', 'Building or changing a feature.');
		// The file changes under the form: the save is refused, though the file is as long as it was.
		await fileService.writeFile(file, VSBuffer.fromString(`# Ours\n${content({ description: 'Opus for features.', when: 'Building a feature.', examples: 'add a setting' })}`));
		button('Save').click();
		await shows(() => !!container.querySelector('.model-router-form .mcp-config-form-error')!.textContent);
		const refused = container.querySelector('.model-router-form .mcp-config-form-error')!.textContent;
		button('Cancel').click();
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('When to use route 1', 'Building or changing a feature.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.deepStrictEqual({ shown, refused, saved: (await fileService.readFile(file)).value.toString() }, {
			shown: { title: 'Edit Model Router', name: 'Daily Driver', when: 'Building a feature. Examples: "add a setting"', models: ['opus', 'Haiku'] },
			refused: 'daily-driver.model-router.yaml has changed since it was opened here. Cancel, and edit the router again.',
			// Only what changed is written, so the file's comments stay. A `when` that is written takes the place of the listed examples.
			saved: `# Ours\n${content({ description: 'Opus for features, Haiku for the rest.', when: 'Building or changing a feature.' })}`,
		});
	});

	test('opens the router that a file defines in the form, and leaves a form that is showing', async () => {
		const { widget, container, fileService } = createWidget();
		const router = (name: string) => URI.file(`/home/.agents/model-routers/${name}.model-router.yaml`);
		const content = (displayName: string) => `version: 1\ndisplay-name: ${displayName}\ndescription: Two models.\nroutes:\n  - model: claude-opus\n    when: Building a feature.\n  - model: claude-haiku\n    when: Quick questions.\n`;
		await fileService.writeFile(router('daily-driver'), VSBuffer.fromString(content('Daily Driver')));
		await fileService.writeFile(router('broken'), VSBuffer.fromString(content('Broken')));
		const openedName = () => container.querySelector<HTMLInputElement>('[aria-label="Router name"]')?.value;
		const results = [await widget.openRouterOfFile(router('unlisted'))];
		const unlisted = openedName();
		results.push(await widget.openRouterOfFile(router('daily-driver')));
		const opened = openedName();
		results.push(await widget.openRouterOfFile(router('broken')), await widget.openRouterOfFile(router('daily-driver')));
		assert.deepStrictEqual({ unlisted, opened, whileAFormShows: openedName(), results }, {
			unlisted: undefined, opened: 'Daily Driver', whileAFormShows: 'Daily Driver',
			results: [
				{ kind: 'blocked', reason: 'unlisted.model-router.yaml is not one of the model routers listed here.' },
				{ kind: 'form' },
				{ kind: 'blocked', reason: 'Save or cancel the model router that is open first.' },
				{ kind: 'form' },
			],
		});
	});

	test('a request to tune a router says what the decision did with the message and how the routes matched it, on one short line cut between characters', () => {
		const tune = (reason: IModelRouterDecisionTarget['reason'], action: IModelRouterDecisionTarget['action'], matches?: IModelRouterDecisionTarget['matches'], text = 'fix the\n\tflaky test') => describeDecisionForTuning({ model: 'model-router:daily', action, reason, route: 'quick', ...(matches ? { matches } : {}), text }, 'daily.model-router.yaml');
		assert.deepStrictEqual({
			matched: tune('freshPick', 'picked', [{ route: 'quick', percent: 80 }, { route: 'bug-fix', percent: 12 }]),
			matchedAlone: tune('newWork', 'moved'),
			usedFirst: tune('noClearFit', 'usedFirst', [{ route: 'bug-fix', percent: 35 }, { route: 'quick', percent: 30 }]),
			stayedUnclear: tune('noRouteWon', 'stayed'),
			// The route the chat stayed on can be the one the message matches best on its own, and the request says which it was.
			continues: tune('carriedOn', 'stayed', [{ route: 'quick', percent: 90 }, { route: 'write', percent: 10 }]),
			wentBack: tune('wentBack', 'moved'),
			movedUp: tune('movedUp', 'moved', [{ route: 'bug-fix', percent: 96 }]),
			cannotUse: tune('routeUnavailable', 'stayed'),
			tooLong: tune('chatTooLong', 'stayed'),
			noText: tune('freshPick', 'picked', undefined, ' '),
			long: quoteDecisionMessage(`${'a '.repeat(149)}bc and more`),
			// An emoji takes two code units, and the cut would fall between them.
			emoji: quoteDecisionMessage(`${'a'.repeat(299)}\u{1F600} and more`),
		}, {
			matched: 'In daily.model-router.yaml, "fix the flaky test" went to the quick route. On its own, the message matched: quick 80%, bug-fix 12%.',
			matchedAlone: 'In daily.model-router.yaml, "fix the flaky test" went to the quick route.',
			usedFirst: 'In daily.model-router.yaml, "fix the flaky test" matched no route clearly, so it ran on quick, the fallback route. On its own, the message matched: bug-fix 35%, quick 30%.',
			stayedUnclear: 'In daily.model-router.yaml, "fix the flaky test" matched no route clearly, so the chat stayed on the quick route.',
			continues: 'In daily.model-router.yaml, "fix the flaky test" stayed on the quick route because it continues earlier work, which no route\'s wording decides. On its own, the message matched: quick 90%, write 10%.',
			wentBack: 'In daily.model-router.yaml, "fix the flaky test" went back to the quick route because it continues earlier work there, which no route\'s wording decides.',
			movedUp: 'In daily.model-router.yaml, "fix the flaky test" continues earlier work on a low-cost model, and moved up to the quick route because it clearly matched it. On its own, the message matched: bug-fix 96%.',
			cannotUse: 'In daily.model-router.yaml, "fix the flaky test" matched a route that can\'t be used, so the chat stayed on the quick route.',
			tooLong: 'In daily.model-router.yaml, "fix the flaky test" matched a route whose model the chat was too long for, so the chat stayed on the quick route, which no route\'s wording decides.',
			noText: 'In daily.model-router.yaml, a message with no text went to the quick route.',
			long: `${'a '.repeat(149)}bc…`,
			emoji: `${'a'.repeat(299)}…`,
		});
	});

	test('a router is listed for its file only when this window\'s own agent has it', () => {
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		// A router this window registered with another agent host is read from the same file.
		const elsewhere = model('model-router:registered', 'Daily Driver', { targetChatSessionType: 'remote-agent-host-copilot', detailsResource: file, modelRouterRoutes: [] });
		const listed = (...rows: ILanguageModelChatMetadata[]) => isModelRouterListed({ getLanguageModelIds: () => rows.map(row => row.id), lookupLanguageModel: id => rows.find(row => row.id === id) }, file);
		assert.deepStrictEqual({
			own: listed(models.get('daily')!),
			ownAndElsewhere: listed(elsewhere, models.get('daily')!),
			onlyElsewhere: listed(elsewhere),
			anotherFile: listed(models.get('broken')!),
			notARouter: listed(model('claude-opus', 'Opus', { detailsResource: file })),
		}, { own: true, ownAndElsewhere: true, onlyElsewhere: false, anotherFile: false, notARouter: false });
	});

	test('a chat about changing a router starts on the model of its fallback route, among its own agent\'s models', () => {
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const router = (routes: ILanguageModelChatMetadata['modelRouterRoutes']) => model('model-router:daily-driver', 'Daily Driver', { detailsResource: file, modelRouterRoutes: routes });
		// Another agent host has a model of the same id, which is not this window's own agent's.
		const elsewhere = model('claude-opus', 'Opus', { vendor: 'remote', targetChatSessionType: 'remote-agent-host-copilot' });
		const tuningModel = (...rows: ILanguageModelChatMetadata[]) => {
			const listed = new Map(rows.map(row => [`${row.vendor}:${row.id}`, row]));
			return getModelRouterTuningModel({ getLanguageModelIds: () => [...listed.keys()], lookupLanguageModel: id => listed.get(id) }, file);
		};
		assert.deepStrictEqual({
			firstRoute: tuningModel(elsewhere, models.get('haiku')!, models.get('opus')!, router([{ model: 'Opus', modelId: 'claude-opus' }, { model: 'Haiku', modelId: 'claude-haiku' }])),
			markedRoute: tuningModel(models.get('haiku')!, models.get('opus')!, router([{ model: 'Opus', modelId: 'claude-opus' }, { model: 'Haiku', modelId: 'claude-haiku', fallback: true }])),
			// A host that does not say which model a route runs on, and a model that is gone, leave the chat on its default.
			noModelId: tuningModel(models.get('opus')!, router([{ model: 'Opus' }])),
			modelGone: tuningModel(models.get('haiku')!, router([{ model: 'Opus', modelId: 'claude-opus' }])),
			noRouter: tuningModel(models.get('opus')!),
		}, { firstRoute: `${harnessId}:claude-opus`, markedRoute: `${harnessId}:claude-haiku`, noModelId: undefined, modelGone: undefined, noRouter: undefined });
	});

	test('the form\'s Fallback picks the route used when none clearly fits, and the file names it unless it is the first', async () => {
		const { container, fileService, button, type, start } = createWidget();
		start('Start Blank').click();
		// The first group offers the fallback. The levels of Copilot Fusion are in another.
		const choices = () => [...container.querySelector('.model-router-form-fallback .monaco-custom-radio')!.querySelectorAll<HTMLElement>('.monaco-button')];
		const fallback = () => ({
			// The route that is chosen is starred.
			offered: choices().map(choice => `${choice.textContent}${choice.classList.contains('active') ? ' *' : ''}`),
			shown: container.querySelector<HTMLElement>('.model-router-form-fallback')!.parentElement!.style.display !== 'none',
			// Which routes say that they are the fallback.
			marked: [...container.querySelectorAll<HTMLElement>('.model-router-form-route-note')].map(note => note.style.display !== 'none'),
		});
		const opened = fallback();
		type('Route 2 name', 'Quick');
		choices()[1].click();
		const named = fallback();
		// Without the route, the first is the fallback again, and one route has no other to fall back from.
		container.querySelector<HTMLElement>('[aria-label="Remove Route 2"]')!.click();
		const removed = fallback();
		button('Add Route').click();
		type('Route 2 name', 'Quick');
		choices()[1].click();
		type('Router name', 'Work Day');
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('When to use route 1', 'Building a feature.');
		type('When to use route 2', 'Quick questions.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Create').click();
		await written;
		assert.deepStrictEqual({ opened, named, removed, content: (await fileService.readFile(URI.file('/.agents/model-routers/work-day.model-router.yaml'))).value.toString() }, {
			opened: { offered: ['Route 1 *', 'Route 2'], shown: true, marked: [true, false] },
			named: { offered: ['Route 1', 'Quick *'], shown: true, marked: [false, true] },
			removed: { offered: ['Route 1 *'], shown: false, marked: [false] },
			content: 'version: 1\ndisplay-name: Work Day\ndescription: Opus for features, Haiku for the rest.\nfallback: quick\nroutes:\n  - model: claude-opus\n    when: Building a feature.\n  - name: quick\n    model: claude-haiku\n    when: Quick questions.\n',
		});
	});

	test('the effort of a route without its own is only said to be picked by the router while there is another route, and one chosen before that is kept', async () => {
		const { container, start, listModels, describeDefaultEffort, chooseSetting, modelField } = createWidget();
		listModels(fusion);
		start('Start Blank').click();
		container.querySelector<HTMLElement>('[aria-label="Remove Route 2"]')!.click();
		const fallback = (label: string) => [...container.querySelectorAll<HTMLElement>('.model-router-form-fallback .monaco-button')].find(choice => choice.textContent === label)!.click();
		const withFusion = await describeDefaultEffort(1);
		fallback('Route 1');
		const alone = await describeDefaultEffort(1);
		await chooseSetting(1, 'Effort Level', 'High');
		container.querySelector<HTMLElement>('.mcp-config-form-kv-add .monaco-button')!.click();
		assert.deepStrictEqual({ withFusion, alone, withAnother: await describeDefaultEffort(1), kept: modelField(1).settings }, {
			withFusion: 'Default, The router picks the effort for each chat',
			alone: 'Default, What the model runs at by itself, while the router has no other route to pick from',
			withAnother: 'Default, The router picks the effort for each chat',
			kept: 'High \u00b7 200K',
		});
	});

	test('a new router falls back to Copilot Fusion where the agent has it, at a level of the account\'s, or to a route', async () => {
		const { container, fileService, button, type, start, listModels } = createWidget();
		listModels(fusion);
		start('Start Blank').click();
		const groups = () => [...container.querySelectorAll<HTMLElement>('.model-router-form-fallback .monaco-custom-radio')];
		const choices = (group: HTMLElement) => [...group.querySelectorAll<HTMLElement>('.monaco-button')];
		// What is chosen is starred. The levels show while Copilot Fusion is the fallback.
		const read = (group: HTMLElement) => group.style.display === 'none' ? undefined : choices(group).map(choice => `${choice.textContent}${choice.classList.contains('active') ? ' *' : ''}`);
		const state = () => ({
			fallback: read(groups()[0]),
			level: read(groups()[1]),
			canCreate: !button('Create').classList.contains('disabled'),
			canSwitch: !container.querySelector('.model-router-form-switching .monaco-custom-toggle')!.classList.contains('disabled'),
		});
		container.querySelector<HTMLElement>('[aria-label="Remove Route 2"]')!.click();
		type('Router name', 'Work Day');
		type('Router description', 'Opus for features, Copilot Fusion for the rest.');
		// The one route is routed to beside Copilot Fusion, so it says when, and a chat can move between the two.
		const opened = state();
		type('When to use route 1', 'Building a feature.');
		// With the route as the fallback there is nothing to route between.
		choices(groups()[0])[1].click();
		const route = state();
		choices(groups()[0])[0].click();
		choices(groups()[1])[1].click();
		const high = state();
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Create').click();
		await written;
		assert.deepStrictEqual({ opened, route, high, content: (await fileService.readFile(URI.file('/.agents/model-routers/work-day.model-router.yaml'))).value.toString() }, {
			opened: { fallback: ['Copilot Fusion *', 'Route 1'], level: ['Standard *', 'High'], canCreate: false, canSwitch: true },
			route: { fallback: ['Copilot Fusion', 'Route 1 *'], level: undefined, canCreate: true, canSwitch: false },
			high: { fallback: ['Copilot Fusion *', 'Route 1'], level: ['Standard', 'High *'], canCreate: true, canSwitch: true },
			content: 'version: 1\ndisplay-name: Work Day\ndescription: Opus for features, Copilot Fusion for the rest.\nfallback: copilot-fusion-high\nroutes:\n  - model: claude-opus\n    when: Building a feature.\n',
		});
	});

	test('Copilot Fusion as the fallback takes the room of one route, and is the fallback of a new router whenever the agent lists it', () => {
		const choices = (container: HTMLElement) => [...container.querySelector('.model-router-form-fallback .monaco-custom-radio')!.querySelectorAll<HTMLElement>('.monaco-button')];
		const read = (container: HTMLElement) => choices(container).map(choice => `${choice.textContent}${choice.classList.contains('active') ? ' *' : ''}${choice.classList.contains('disabled') ? ', off' : ''}`);
		const full = createWidget();
		full.listModels(fusion);
		full.start('Start Blank').click();
		const add = () => full.button('Add Route');
		for (let routes = 2; routes < 9; routes++) {
			add().click();
		}
		const canAddToNine = !add().classList.contains('disabled');
		// With a route as the fallback there is room for a tenth, and then none for Copilot Fusion.
		choices(full.container)[1].click();
		add().click();
		// A form that opened before the agent listed its models.
		const untouched = createWidget(false, false);
		untouched.start('Start Blank').click();
		const before = read(untouched.container);
		untouched.listModels(fusion);
		const chosen = createWidget(false, false);
		chosen.start('Start Blank').click();
		choices(chosen.container)[1].click();
		chosen.listModels(fusion);
		assert.deepStrictEqual({ canAddToNine, full: read(full.container).slice(0, 2), before, untouched: read(untouched.container), chosen: read(chosen.container) }, {
			canAddToNine: false,
			full: ['Copilot Fusion, off', 'Route 1 *'],
			before: ['Route 1 *', 'Route 2'],
			untouched: ['Copilot Fusion *', 'Route 1', 'Route 2'],
			chosen: ['Copilot Fusion', 'Route 1', 'Route 2 *'],
		});
	});

	test('a form follows the agent\'s models as they are listed, without taking the focus from the field being typed in', () => {
		const { container, type, listModels, start, modelFields } = createWidget(false, false);
		start('Start Blank').click();
		const name = () => container.querySelector<HTMLInputElement>('[aria-label="Route 1 name"]')!;
		type('Route 1 name', 'feature');
		name().focus();
		name().setSelectionRange(2, 4);
		const before = modelFields();
		listModels();
		const first = modelFields();
		// The two routes start on different models, which routes without a name need, and keep them when another is listed.
		listModels(model('claude-sonnet', 'Sonnet'));
		assert.deepStrictEqual({ before, first, later: modelFields(), focused: mainWindow.document.activeElement === name(), value: name().value, selection: [name().selectionStart, name().selectionEnd] }, {
			before: ['No models available', 'No models available'],
			first: ['Opus', 'Haiku'],
			later: ['Opus', 'Haiku'],
			focused: true,
			value: 'feature',
			selection: [2, 4],
		});
	});

	test('a list of models that is open stays open as the agent\'s models change', () => {
		const { listModels, unlistModel, start, modelField, listedModels } = createWidget();
		start('Start Blank').click();
		modelField(1).button.click();
		const lists = (name: string) => listedModels().some(row => row.textContent?.startsWith(name));
		const before = lists('Sonnet');
		listModels(model('claude-sonnet', 'Sonnet'));
		const added = lists('Sonnet');
		unlistModel('opus');
		assert.deepStrictEqual({ before, added, open: modelField(1).button.getAttribute('aria-expanded'), removed: !lists('Opus'), field: modelField(1).model }, {
			// The route keeps the model it was on, as a file would name it.
			before: false, added: true, open: 'true', removed: true, field: 'claude-opus',
		});
	});

	test('a form taller than the page scrolls with the workbench\'s scrollbar, which follows the field that takes the focus', async () => {
		const { container, widget, start } = createWidget();
		widget.layout(200, 900);
		start('Start Blank').click();
		const page = container.querySelector<HTMLElement>('.model-routers-form-page')!;
		const viewport = page.querySelector<HTMLElement>('.model-routers-form-viewport')!;
		const scrolled = new Promise<void>(resolve => store.add(DOM.addDisposableListener(viewport, DOM.EventType.SCROLL, () => resolve())));
		container.querySelector<HTMLElement>('[aria-label="Guidance for route 2"]')!.focus();
		await scrolled;
		const slider = page.querySelector<HTMLElement>('.model-routers-form-scrollable > .scrollbar.vertical > .slider')!;
		assert.deepStrictEqual({ scrollsNatively: mainWindow.getComputedStyle(viewport).overflowY, nativeScrollbarWidth: viewport.offsetWidth - viewport.clientWidth, scrolled: viewport.scrollTop > 0, sliderMoved: parseFloat(slider.style.top) > 0 }, {
			scrollsNatively: 'auto',
			nativeScrollbarWidth: 0,
			scrolled: true,
			sliderMoved: true,
		});
	});

	test('a route removed while the form is scrolled down leaves the route that takes the focus in view', async () => {
		const { container, widget, button, start } = createWidget();
		// A short viewport exposes the delayed layout of newly created multiline fields.
		widget.layout(40, 900);
		start('Start Blank').click();
		button('Add Route').click();
		const viewport = container.querySelector<HTMLElement>('.model-routers-form-viewport')!;
		const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
		container.querySelector<HTMLElement>('[aria-label="Guidance for route 3"]')!.focus();
		await nextFrame();
		container.querySelector<HTMLElement>('[aria-label="Remove Route 3"]')!.click();
		await nextFrame();
		const focused = mainWindow.document.activeElement as HTMLElement;
		const field = focused.getBoundingClientRect();
		const view = viewport.getBoundingClientRect();
		assert.deepStrictEqual({ focused: focused.getAttribute('aria-label'), inView: field.top >= view.top && field.bottom <= view.bottom }, {
			focused: 'Route 2 name',
			inView: true,
		}, JSON.stringify({ field: field.toJSON(), view: view.toJSON(), scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight }));
	});

	test('a route added to the form starts on a model no route is on yet, as routes without a name need', async () => {
		const { container, fileService, button, shows, listModels, start, modelFields: chosen } = createWidget();
		listModels(model('claude-sonnet', 'Sonnet'));
		const addRoute = () => container.querySelector<HTMLElement>('.mcp-config-form-kv-add .monaco-button')!.click();
		start('Start Blank').click();
		addRoute();
		const third = chosen();
		// Once every model has a route, a new one starts on the first.
		addRoute();
		const fourth = chosen();
		button('Cancel').click();
		// A file can name a listed model another way, which is still that model.
		await fileService.writeFile(URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml'), VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: copilot/claude-opus\n    when: One.\n  - model: claude-haiku\n    when: Two.\n'));
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		addRoute();
		assert.deepStrictEqual({ third, fourth, edited: chosen() }, {
			third: ['Opus', 'Haiku', 'Sonnet'],
			fourth: ['Opus', 'Haiku', 'Sonnet', 'Opus'],
			edited: ['Opus', 'Haiku', 'Sonnet'],
		});
	});

	test('Escape keeps the form open once it has changes, so what was typed is not lost', () => {
		const { button, type, listModels, contextKeyService, start } = createWidget(false, false);
		start('Start Blank').click();
		const changed = () => contextKeyService.getContextKeyValue(ModelRouterFormChangedContext.key);
		const opened = changed();
		// Models given to its routes as the agent lists them are what the form opened with.
		listModels();
		const listed = changed();
		type('Router name', 'Daily Driver');
		const typed = changed();
		type('Router name', '');
		const undone = changed();
		button('Cancel').click();
		// Models listed while something typed is in the form are still what it opened with once that is undone.
		listModels(model('claude-sonnet', 'Sonnet'));
		start('Start Blank').click();
		type('Router name', 'Daily Driver');
		listModels(model('claude-sonnet-later', 'Sonnet Later'));
		type('Router name', '');
		assert.deepStrictEqual({ opened, listed, typed, undone, undoneAfterListing: changed() }, { opened: false, listed: false, typed: true, undone: false, undoneAfterListing: false });
	});

	test('a router menu that waits on its file does not open over a menu asked for after it', async () => {
		const { container, fileService, nextMenu, onDidShowMenu } = createWidget();
		await fileService.writeFile(URI.file('/home/.agents/model-routers/broken.model-router.yaml'), VSBuffer.fromString('version: 1\n'));
		const moreActions = (name: string) => container.querySelector<HTMLElement>(`[aria-label="More Actions for ${name}"]`)!;
		const menus: string[] = [];
		store.add(onDidShowMenu(labels => menus.push(labels.includes('Fix with AI') ? 'broken' : 'Daily Driver')));
		moreActions('broken').click();
		moreActions('Daily Driver').click();
		// Asked for again, the menu of the router with the file opens once its file has been read.
		const last = nextMenu();
		moreActions('broken').click();
		await last;
		assert.deepStrictEqual(menus, ['Daily Driver', 'broken']);
	});

	test('a router menu that waits on its file does not open over the menu under an Edit button opened after it', async () => {
		const { container, fileService, onDidShowMenu } = createWidget();
		const file = URI.file('/home/.agents/model-routers/broken.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\n'));
		const menus: string[][] = [];
		store.add(onDidShowMenu(labels => menus.push(labels)));
		container.querySelector<HTMLElement>('[aria-label="More Actions for broken"]')!.click();
		container.querySelector<HTMLElement>('[aria-label="More Ways to Edit Daily Driver"]')!.click();
		// The file is read again after the menu asked for it, so the menu has had its file once this settles.
		await fileService.readFile(file);
		await timeout(0);
		assert.deepStrictEqual(menus, [['Edit with AI...']]);
	});

	test('a page too short for the ways to start a router keeps room for routers, and scrolls', () => {
		const { widget, container } = createWidget();
		widget.layout(100, 400);
		const list = container.querySelector<HTMLElement>('.model-routers-list')!;
		assert.deepStrictEqual({
			tree: container.querySelector<HTMLElement>('.model-routers-tree')!.style.height,
			page: container.querySelector<HTMLElement>('.model-routers-list-scrollable')!.style.height,
			scrolls: list.style.overflowY,
		}, { tree: '186px', page: '100px', scrolls: 'auto' });
	});

	test('a router whose file does not read as a router has no Edit... on its menu, as the form can\'t show it', async () => {
		const { container, fileService, nextMenu } = createWidget();
		const file = URI.file('/home/.agents/model-routers/broken.model-router.yaml');
		const menu = () => {
			const shown = nextMenu();
			container.querySelector<HTMLElement>('[aria-label="More Actions for broken"]')!.click();
			return shown;
		};
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n'));
		const broken = await menu();
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n'));
		assert.deepStrictEqual({ broken, readable: await menu() }, {
			broken: ['Open File', 'Edit with AI...', 'Fix with AI', 'Delete'],
			readable: ['Edit...', 'Open File', 'Edit with AI...', 'Fix with AI', 'Delete'],
		});
	});

	test('Delete on a router\'s menu deletes its file once the user agrees', async () => {
		const { container, fileService, choose, chosenDone, nextConfirmation } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n'));
		const ask = (answer: boolean) => {
			const asked = nextConfirmation(answer);
			choose('Delete');
			container.querySelector<HTMLElement>('[aria-label="More Actions for Daily Driver"]')!.click();
			return asked;
		};
		const { message, detail, primaryButton, type } = await ask(false);
		// The action that was cancelled is over before the file is looked at, and before it is asked for again.
		await chosenDone();
		const kept = await fileService.exists(file);
		await ask(true);
		await chosenDone();
		assert.deepStrictEqual({ message, detail, primaryButton, type, kept, exists: await fileService.exists(file) }, {
			message: 'Are you sure you want to delete \'Daily Driver\'?',
			detail: 'This action cannot be undone.',
			primaryButton: 'Delete',
			type: 'warning',
			kept: true,
			exists: false,
		});
	});

	test('a deleted router\'s file goes to the trash where there is one', async () => {
		const provider = new TrashFileSystemProvider();
		const { container, fileService, choose, chosenDone, nextConfirmation } = createWidget(false, true, provider);
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n'));
		const asked = nextConfirmation(true);
		choose('Delete');
		container.querySelector<HTMLElement>('[aria-label="More Actions for Daily Driver"]')!.click();
		await asked;
		await chosenDone();
		assert.deepStrictEqual({ useTrash: provider.deletions.map(options => options.useTrash), exists: await fileService.exists(file) }, {
			useTrash: [true],
			exists: false,
		});
	});

	test('a router whose file can\'t be deleted keeps it, and the user is told why', async () => {
		const { container, fileService, choose, chosenDone, nextConfirmation, nextError } = createWidget(true);
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n'));
		const refused = nextError();
		const asked = nextConfirmation(true);
		choose('Delete');
		container.querySelector<HTMLElement>('[aria-label="More Actions for Daily Driver"]')!.click();
		await asked;
		await chosenDone();
		assert.deepStrictEqual({ error: await refused, exists: await fileService.exists(file) }, {
			error: 'Daily Driver could not be deleted. daily-driver.model-router.yaml has unsaved changes in an editor. Save or revert them first.',
			exists: true,
		});
	});

	test('the search takes the focus when the last router it lists goes, as its row can\'t keep it, and the first way to start a router when there is no search', () => {
		const { container, search, rows, starts, unlistModel } = createWidget();
		search('daily');
		container.querySelector<HTMLElement>('[aria-label="More Actions for Daily Driver"]')!.focus();
		const focusedRow = container.querySelector('.model-routers-widget .monaco-list')!.contains(mainWindow.document.activeElement);
		unlistModel('daily');
		const searched = { rows: rows(), focused: mainWindow.document.activeElement === container.querySelector('.model-routers-search-container input') };
		search('');
		container.querySelector<HTMLElement>('[aria-label="More Actions for broken"]')!.focus();
		unlistModel('broken');
		assert.deepStrictEqual({ focusedRow, searched, withoutRouters: mainWindow.document.activeElement === starts()[0] }, { focusedRow: true, searched: { rows: [], focused: true }, withoutRouters: true });
	});

	test('a router the agent warns about opens in the form when its file reads as a router, and its only route needs no when', async () => {
		const { container, fileService, button, type, shows } = createWidget();
		const file = URI.file('/home/.agents/model-routers/broken.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: Haiku.\nroutes:\n  - model: claude-haiku\n    guidance: Keep answers short.\n'));
		container.querySelectorAll<HTMLElement>('.monaco-list-row')[3].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await shows(() => !!container.querySelector('.model-router-form'));
		type('Router description', 'Haiku for everything.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.strictEqual((await fileService.readFile(file)).value.toString(), 'version: 1\ndescription: Haiku for everything.\nroutes:\n  - model: claude-haiku\n    guidance: Keep answers short.\n');
	});

	test('a router whose file has unsaved changes in an editor is not opened in the form', async () => {
		const { container, fileService, nextError } = createWidget(true);
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = 'version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n';
		await fileService.writeFile(file, VSBuffer.fromString(content));
		const notOpened = nextError();
		container.querySelector<HTMLElement>('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual({ error: await notOpened, form: !!container.querySelector('.model-router-form'), content: (await fileService.readFile(file)).value.toString() }, {
			error: 'Daily Driver could not be opened to edit. daily-driver.model-router.yaml has unsaved changes in an editor. Save or revert them first.',
			form: false,
			content,
		});
	});
});
