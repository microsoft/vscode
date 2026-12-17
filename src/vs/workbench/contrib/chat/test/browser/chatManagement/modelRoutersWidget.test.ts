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
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IConfirmation, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { FileSystemProviderCapabilities, IFileDeleteOptions } from '../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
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
import { ModelRoutersWidget } from '../../../browser/chatManagement/modelRoutersWidget.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';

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
			configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'high'] }, contextSize: { enum: [200_000, 1_000_000] } } },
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

	function createWidget(hasUnsavedChanges = false, hasListedModels = true, provider = new InMemoryFileSystemProvider(), remoteAuthority?: string) {
		const container = DOM.append(mainWindow.document.body, DOM.$('div'));
		container.style.width = '900px';
		container.style.height = '600px';
		store.add({ dispose: () => container.remove() });
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(provider)));
		const instantiationService = workbenchInstantiationService({ fileService: () => fileService }, store);
		// A file's label differs by platform; its path does not.
		instantiationService.stub(ILabelService, 'getUriLabel', (resource: URI) => resource.path);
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
		instantiationService.stub(ILanguageModelsService, new class extends mock<ILanguageModelsService>() {
			override readonly onDidChangeLanguageModels = onDidListModels.event;
			override getLanguageModelIds() { return hasListedModels ? [...models.keys(), ...laterModels.keys()].filter(key => !unlisted.has(key)) : []; }
			override lookupLanguageModel(id: string) { return models.get(id) ?? laterModels.get(id); }
		}());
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
		// The page's buttons run commands, which find their menu and what shows them through these.
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				const command = CommandsRegistry.getCommand(id);
				// Any other command is the one that opens a new chat, which resolves to the chat.
				return (command ? await instantiationService.invokeFunction(command.handler, ...args) : URI.parse('chat:/new')) as T;
			}
		}());
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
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
			const input = container.querySelector<HTMLInputElement>('.management-modal-search input')!;
			input.value = query;
			input.dispatchEvent(new InputEvent('input'));
			return rows();
		};
		const button = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(candidate => candidate.textContent === label)!;
		/** A button of a router's row, or of its details when they show: the first of them is the row's. */
		const rowAction = (ariaLabel: string) => container.querySelector<HTMLElement>(`[aria-label="${ariaLabel}"]`)!;
		/** Picks a router's row, which shows the router beside the table. */
		const openDetails = (name: string) => {
			const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.getAttribute('aria-label')?.startsWith(`${name}.`))!;
			row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			return container.querySelector<HTMLElement>('.management-modal-detail-content')!;
		};
		const type = (ariaLabel: string, value: string) => {
			const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${ariaLabel}"]`)!;
			input.value = value;
			// As typing does, the event bubbles.
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		};
		/** Resolves once the widget has changed what it shows so that `condition` holds, as it does after reading a file. */
		const shows = (condition: () => boolean) => new Promise<void>(resolve => {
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
			observer.observe(container, { childList: true, subtree: true, characterData: true });
		});
		return { widget, container, fileService, rows, search, button, rowAction, openDetails, nextChat: () => Event.toPromise(onDidStartChat.event), type, shows, listModels, nextError: () => Event.toPromise(onDidError.event), nextMenu: () => Event.toPromise(onDidShowMenu.event), onDidShowMenu: onDidShowMenu.event, choose: (label: string) => chosen = label, chosenDone: () => chosenRun, unlistModel, nextConfirmation: (answer: boolean) => { confirmed = answer; return Event.toPromise(onDidConfirm.event); }, contextKeyService: instantiationService.get(IContextKeyService) };
	}

	test('lists this agent\'s routers as a table, by name, with the models their routes run on and how many routes they have, under what the page is and the ways to create one', () => {
		const { container, rows } = createWidget();
		const text = (selector: string, parent: ParentNode = container) => [...parent.querySelectorAll(selector)].map(element => element.textContent);
		assert.deepStrictEqual({
			title: text('.management-modal-title'),
			description: text('.management-modal-description'),
			// The routers are all the page lists, so it has no navigation.
			navigation: container.querySelector<HTMLElement>('.management-modal-nav')!.hidden,
			actions: text('.management-modal-actions .monaco-button'),
			search: container.querySelector<HTMLInputElement>('.management-modal-search input')!.placeholder,
			cells: [...container.querySelectorAll('.monaco-list-row')].map(row => text('.model-router-cell', row)),
			warned: [...container.querySelectorAll('.monaco-list-row')].map(row => !!row.querySelector('.model-router-warning-icon')),
			rows: rows(),
		}, {
			title: ['Custom Copilot Fusion'],
			description: ['A Custom Copilot Fusion picks the model for each chat from routes you write, such as Claude for building and GPT for reviews. A decision model reads your message and picks the route.'],
			navigation: true,
			actions: ['Create with Agent', 'Create Manually'],
			search: 'Search Custom Copilot Fusions',
			cells: [['broken', '', '0'], ['Daily Driver', 'Opus, Haiku', '2']],
			warned: [true, false],
			rows: [
				'broken. Broken on purpose. broken.model-router.yaml has errors: Add `version: 1`.',
				'Daily Driver. 2 routes on Opus, Haiku. Opus for features, Haiku for the rest.',
			],
		});
	});

	test('Create with Agent and Create from Your Recent Chats fill in a chat with the model router skill for the user to send, and Create Manually opens the form', async () => {
		const { container, button, nextChat, nextMenu, choose, chosenDone } = createWidget();
		const described = nextChat();
		button('Create with Agent').click();
		const chats = [await described];
		// The other way to start in a chat is under More Actions.
		const fromChats = nextChat();
		choose('Create from Your Recent Chats');
		const menu = nextMenu();
		container.querySelector<HTMLElement>('.management-modal-actions .management-modal-more-actions')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		const more = await menu;
		await chosenDone();
		chats.push(await fromChats);
		button('Create Manually').click();
		assert.deepStrictEqual({ chats, more, form: container.querySelector('.model-router-form-title')?.textContent }, {
			chats: [
				'/model-router Create a router: ',
				'/model-router Create a router. Look at my recent chats to see what kinds of work I do, and suggest routes for them.',
			],
			more: ['Create from Your Recent Chats'],
			form: 'New Model Router',
		});
	});

	test('with no routers the page says how to create one, and a remote agent\'s routers are only created and changed in a chat', async () => {
		const { container, rows, unlistModel } = createWidget();
		unlistModel('daily');
		unlistModel('broken');
		const text = (selector: string, parent: ParentNode) => [...parent.querySelectorAll(selector)].map(element => element.textContent);
		const remote = createWidget(false, true, undefined, 'ssh-remote+box');
		const remoteRow = [...remote.container.querySelectorAll('.monaco-list-row')].find(row => row.getAttribute('aria-label')?.startsWith('Daily Driver'))!;
		const chat = remote.nextChat();
		remote.rowAction('Edit Daily Driver with AI').click();
		const edited = await chat;
		const details = remote.openDetails('Daily Driver');
		assert.deepStrictEqual({
			rows: rows(),
			message: text('.management-modal-collection-message-title, .management-modal-collection-message-description, .management-modal-collection-message .monaco-button', container),
			remoteActions: text('.management-modal-actions .monaco-button', remote.container),
			remoteRowActions: [...remoteRow.querySelectorAll('.management-modal-row-action')].map(action => action.getAttribute('aria-label')),
			remoteDetailsActions: text('.model-router-details-actions .monaco-text-button:not(.management-modal-icon-button)', details).map(label => label?.trim()),
			edited,
		}, {
			rows: [],
			message: ['No Custom Copilot Fusions Yet', 'Say which model to use for which kind of work, and the agent writes the routes with you.', 'Create with Agent', 'Create Manually'],
			remoteActions: ['Create with Agent'],
			remoteRowActions: ['Edit Daily Driver with AI', 'More Actions for Daily Driver'],
			remoteDetailsActions: ['Edit with AI'],
			edited: '/model-router In daily-driver.model-router.yaml, ',
		});
	});

	test('a search narrows the routers by a spaced or dashed query or by a route, says when it finds none, and Clear Search lists them again', () => {
		const { container, search, rows, button } = createWidget();
		const dailyDriver = ['Daily Driver. 2 routes on Opus, Haiku. Opus for features, Haiku for the rest.'];
		const searches = {
			spaced: search('daily driver'),
			dashed: search('daily-driver'),
			route: search('quick questions'),
			warning: search('add `version').length,
			none: search('nothing like this'),
			noneSays: container.querySelector('.management-modal-collection-message-title')?.textContent,
		};
		button('Clear Search').click();
		assert.deepStrictEqual({ ...searches, cleared: rows().length, message: container.querySelector<HTMLElement>('.management-modal-collection-message')!.hidden }, {
			spaced: dailyDriver, dashed: dailyDriver, route: dailyDriver, warning: 1, none: [], noneSays: 'No Matching Custom Copilot Fusions',
			cleared: 2, message: true,
		});
	});

	test('a router that is picked shows beside the table: the ways to change it, what it is for, each route, whether its chats change route, and its file', async () => {
		const { container, fileService, openDetails, listModels, shows } = createWidget();
		await fileService.writeFile(URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml'), VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n'));
		listModels(model('model-router:team', 'Team', { tooltip: 'Plans on Opus.', modelRouterRoutes: [{ model: 'Opus', when: 'Planning.' }, { model: 'Haiku', when: 'The rest.' }], modelRouterSwitching: 'auto' }));
		const text = (selector: string, parent: ParentNode) => [...parent.querySelectorAll(selector)].map(element => element.textContent?.trim());
		const read = (name: string) => {
			const details = openDetails(name);
			return {
				title: container.querySelector('.management-modal-panel-title')?.textContent,
				actions: [...text('.model-router-details-actions .monaco-text-button:not(.management-modal-icon-button)', details), ...[...details.querySelectorAll('.model-router-details-actions .management-modal-icon-button')].map(button => button.getAttribute('aria-label'))],
				warning: text('.model-router-details-warning', details),
				description: text('.model-router-details-description', details),
				routes: [...details.querySelectorAll('.model-router-details-route')].map(route => text('.model-router-details-route-name, .model-router-details-route-note, .model-router-details-route-model, .model-router-details-route-when', route)),
				facts: text('dt, dd > span, dd > p, dd a', details),
			};
		};
		const dailyDriver = read('Daily Driver');
		const broken = read('broken');
		const team = read('Team');
		openDetails('Daily Driver');
		[...container.querySelectorAll<HTMLElement>('.model-router-details-actions .monaco-text-button')].find(button => button.textContent?.trim() === 'Edit')!.click();
		await shows(() => !!container.querySelector('.model-router-form'));
		assert.deepStrictEqual({ dailyDriver, broken, team, form: container.querySelector('.model-router-form-title')?.textContent }, {
			dailyDriver: {
				title: 'Daily Driver',
				actions: ['Edit', 'Edit with AI', 'More Actions for Daily Driver'],
				warning: [],
				description: ['Opus for features, Haiku for the rest.'],
				routes: [
					['feature', 'Used when no route clearly fits', 'Opus \u00b7 High', 'Building a feature.'],
					// A route without a name is named after its model.
					['Haiku', 'Quick questions.'],
				],
				facts: ['Route switching', 'Off', 'A chat keeps the route and model picked for its first message.', 'File', '/home/.agents/model-routers/daily-driver.model-router.yaml'],
			},
			broken: {
				title: 'broken',
				actions: ['Edit', 'Edit with AI', 'Fix with AI', 'More Actions for broken'],
				warning: ['broken.model-router.yaml has errors: Add `version: 1`.'],
				description: ['Broken on purpose.'],
				routes: [],
				facts: ['File', '/home/.agents/model-routers/broken.model-router.yaml'],
			},
			team: {
				title: 'Team',
				actions: [],
				warning: [],
				description: ['Plans on Opus.'],
				routes: [['Opus', 'Used when no route clearly fits', 'Planning.'], ['Haiku', 'The rest.']],
				facts: ['Route switching', 'On', 'A message that starts other work moves the chat to the route that fits it, so the model can change from one message to the next.'],
			},
			form: 'Edit Model Router',
		});
	});

	test('Route Switching in the form is written to the router\'s file, a router with one route can\'t turn it on, and a row says when it is on', async () => {
		const { container, fileService, button, shows, listModels, rows, rowAction } = createWidget();
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('# Mine\nversion: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n'));
		const checkbox = () => container.querySelector<HTMLElement>('.model-router-form-switching .monaco-custom-toggle')!;
		const field = () => [checkbox().getAttribute('aria-label'), checkbox().getAttribute('aria-checked'), checkbox().getAttribute('aria-disabled'), container.querySelector(`#${checkbox().getAttribute('aria-describedby')}`)!.textContent];
		/** Opens the router in the form, changes route switching and saves. Resolves with the field as it opened, and the file as it was saved. */
		const change = async () => {
			rowAction('Edit Daily Driver').click();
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

		rowAction('Edit Daily Driver').click();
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
			row: 'Team. 2 routes on Opus, Haiku. Route switching on. Plans on Opus.',
		});
	});

	test('the form writes a new router to the user\'s folder', async () => {
		const { container, fileService, button, type } = createWidget();
		button('Create Manually').click();
		// Routes can run on the agent's models, not on ones that route themselves.
		const selects = () => [...container.querySelector('.model-router-form-route')!.querySelectorAll('select')];
		const choose = (select: HTMLSelectElement, index: number) => {
			select.selectedIndex = index;
			select.dispatchEvent(new UIEvent('change'));
		};
		const offered = selects().map(select => [...select.options].map(option => option.textContent));
		// Opus can be fixed to High on its long window. Haiku, the second route's model, has neither to choose.
		choose(selects()[1], 2);
		choose(selects()[2], 1);
		type('Guidance for route 1', 'Plan first.\nThen run the tests.');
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
			taken,
			incomplete,
			canCreateWhileWriting,
			content: (await fileService.readFile(URI.file('/.agents/model-routers/work-day.model-router.yaml'))).value.toString(),
		}, {
			offered: [['Opus', 'Haiku'], ['Default', 'Low', 'High'], ['Default', 'Long (1M)']],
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
				'    effort: high',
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
		const { container, type, unlistModel, listModels, button } = createWidget();
		button('Create Manually').click();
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

	test('a route\'s model changes what its effort and context offer without drawing the route again', () => {
		const { container, button } = createWidget();
		button('Create Manually').click();
		const route = container.querySelector('.model-router-form-route')!;
		const guidance = route.querySelector('[aria-label="Guidance for route 1"]')!;
		const [modelSelect, ...settings] = route.querySelectorAll('select');
		const choose = (select: HTMLSelectElement, index: number) => {
			select.selectedIndex = index;
			select.dispatchEvent(new UIEvent('change'));
		};
		const offered = () => settings.map(select => ({ options: [...select.options].map(option => option.textContent), chosen: select.selectedOptions[0]?.textContent, disabled: select.disabled }));
		choose(settings[0], 2);
		const opus = offered();
		choose(modelSelect, 1);
		const haiku = offered();
		choose(modelSelect, 0);
		assert.deepStrictEqual({ opus, haiku, opusAgain: offered(), kept: [route, guidance, modelSelect, ...settings].every(element => element.isConnected) }, {
			opus: [{ options: ['Default', 'Low', 'High'], chosen: 'High', disabled: false }, { options: ['Default', 'Long (1M)'], chosen: 'Default', disabled: false }],
			haiku: [{ options: ['Default'], chosen: 'Default', disabled: true }, { options: ['Default'], chosen: 'Default', disabled: true }],
			opusAgain: [{ options: ['Default', 'Low', 'High'], chosen: 'Default', disabled: false }, { options: ['Default', 'Long (1M)'], chosen: 'Default', disabled: false }],
			kept: true,
		});
	});

	test('the form writes a router with one route, which is all a router needs, and says why its only route can\'t be removed', async () => {
		const { container, fileService, button, type } = createWidget();
		button('Create Manually').click();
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
		const { container, fileService, button, type, shows, rowAction } = createWidget();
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
		rowAction('Edit Daily Driver').click();
		await shows(() => !!container.querySelector('.model-router-form'));
		const shown = {
			title: container.querySelector('.model-router-form-title')!.textContent,
			name: container.querySelector<HTMLInputElement>('[aria-label="Router name"]')!.value,
			// The example requests an earlier version listed are part of `when`.
			when: container.querySelector<HTMLTextAreaElement>('[aria-label="When to use route 1"]')!.value,
			// A model the agent does not list is offered as the file writes it, and a context size the model does not have stays.
			selects: [...container.querySelectorAll<HTMLSelectElement>('.model-router-form select')].map(select => select.selectedOptions[0]?.textContent),
		};
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('When to use route 1', 'Building or changing a feature.');
		// The file changes under the form: the save is refused, though the file is as long as it was.
		await fileService.writeFile(file, VSBuffer.fromString(`# Ours\n${content({ description: 'Opus for features.', when: 'Building a feature.', examples: 'add a setting' })}`));
		button('Save').click();
		await shows(() => !!container.querySelector('.model-router-form .mcp-config-form-error')!.textContent);
		const refused = container.querySelector('.model-router-form .mcp-config-form-error')!.textContent;
		button('Cancel').click();
		rowAction('Edit Daily Driver').click();
		await shows(() => !!container.querySelector('.model-router-form'));
		type('Router description', 'Opus for features, Haiku for the rest.');
		type('When to use route 1', 'Building or changing a feature.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.deepStrictEqual({ shown, refused, saved: (await fileService.readFile(file)).value.toString() }, {
			shown: { title: 'Edit Model Router', name: 'Daily Driver', when: 'Building a feature. Examples: "add a setting"', selects: ['opus', 'Default', 'Default', 'Haiku', 'Default', 'Long'] },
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
			usedFirst: 'In daily.model-router.yaml, "fix the flaky test" matched no route clearly, so it ran on quick, the first route. On its own, the message matched: bug-fix 35%, quick 30%.',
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

	test('a chat about changing a router starts on the model of its first route, among its own agent\'s models', () => {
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
			// A host that does not say which model a route runs on, and a model that is gone, leave the chat on its default.
			noModelId: tuningModel(models.get('opus')!, router([{ model: 'Opus' }])),
			modelGone: tuningModel(models.get('haiku')!, router([{ model: 'Opus', modelId: 'claude-opus' }])),
			noRouter: tuningModel(models.get('opus')!),
		}, { firstRoute: `${harnessId}:claude-opus`, noModelId: undefined, modelGone: undefined, noRouter: undefined });
	});

	test('a form follows the agent\'s models as they are listed, without taking the focus from the field being typed in', () => {
		const { container, type, listModels, button } = createWidget(false, false);
		button('Create Manually').click();
		const name = () => container.querySelector<HTMLInputElement>('[aria-label="Route 1 name"]')!;
		const selects = () => [...container.querySelectorAll('.model-router-form-route')].map(route => route.querySelector('select')!);
		const offered = () => [...selects()[0].querySelectorAll('option')].map(option => option.textContent);
		type('Route 1 name', 'feature');
		name().focus();
		name().setSelectionRange(2, 4);
		const before = offered();
		listModels();
		const first = offered();
		// The two routes start on different models, which routes without a name need, and keep them when another is listed.
		listModels(model('claude-sonnet', 'Sonnet'));
		assert.deepStrictEqual({ before, first, later: offered(), chosen: selects().map(select => select.selectedOptions[0]?.textContent), focused: mainWindow.document.activeElement === name(), value: name().value, selection: [name().selectionStart, name().selectionEnd] }, {
			before: [],
			first: ['Opus', 'Haiku'],
			later: ['Opus', 'Haiku', 'Sonnet'],
			chosen: ['Opus', 'Haiku'],
			focused: true,
			value: 'feature',
			selection: [2, 4],
		});
	});

	test('a form taller than the page scrolls with the workbench\'s scrollbar, which follows the field that takes the focus', async () => {
		const { container, widget, button } = createWidget();
		widget.layout(200, 900);
		button('Create Manually').click();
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
		const { container, widget, button } = createWidget();
		// A short viewport exposes the delayed layout of newly created multiline fields.
		widget.layout(40, 900);
		button('Create Manually').click();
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
		const { container, fileService, button, shows, listModels, rowAction } = createWidget();
		listModels(model('claude-sonnet', 'Sonnet'));
		const addRoute = () => container.querySelector<HTMLElement>('.mcp-config-form-kv-add .monaco-button')!.click();
		const chosen = () => [...container.querySelectorAll('.model-router-form-route')].map(route => route.querySelector('select')!.selectedOptions[0]?.textContent);
		button('Create Manually').click();
		addRoute();
		const third = chosen();
		// Once every model has a route, a new one starts on the first.
		addRoute();
		const fourth = chosen();
		button('Cancel').click();
		// A file can name a listed model another way, which is still that model.
		await fileService.writeFile(URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml'), VSBuffer.fromString('version: 1\ndescription: d\nroutes:\n  - model: copilot/claude-opus\n    when: One.\n  - model: claude-haiku\n    when: Two.\n'));
		rowAction('Edit Daily Driver').click();
		await shows(() => !!container.querySelector('.model-router-form'));
		addRoute();
		assert.deepStrictEqual({ third, fourth, edited: chosen() }, {
			third: ['Opus', 'Haiku', 'Sonnet'],
			fourth: ['Opus', 'Haiku', 'Sonnet', 'Opus'],
			edited: ['copilot/claude-opus', 'Haiku', 'Sonnet'],
		});
	});

	test('Escape keeps the form open once it has changes, so what was typed is not lost', () => {
		const { container, button, type, listModels, contextKeyService } = createWidget(false, false);
		button('Create Manually').click();
		// The form says so where the focus is in it, which is where Escape asks.
		const changed = () => contextKeyService.getContext(container.querySelector('.model-router-form')).getValue(ModelRouterFormChangedContext.key);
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
		button('Create Manually').click();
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

	test('a router menu that waits on its file does not open over the page\'s More Actions opened after it', async () => {
		const { container, fileService, onDidShowMenu, rowAction } = createWidget();
		const file = URI.file('/home/.agents/model-routers/broken.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\n'));
		const menus: string[][] = [];
		store.add(onDidShowMenu(labels => menus.push(labels)));
		rowAction('More Actions for broken').click();
		container.querySelector<HTMLElement>('.management-modal-actions .management-modal-more-actions')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		// The file is read again after the menu asked for it, so the menu has had its file once this settles.
		await fileService.readFile(file);
		await timeout(0);
		assert.deepStrictEqual(menus, [['Create from Your Recent Chats']]);
	});

	test('the focus stays where it is as the agent lists its models: on a button of what the page says in place of the table, and on the link to a router\'s file', () => {
		const { container, openDetails, listModels, unlistModel } = createWidget();
		const focused = () => {
			const active = mainWindow.document.activeElement;
			return active?.closest('.management-modal-collection-message') ? active.textContent : active?.closest('.management-modal-search') ? 'search' : (active as HTMLElement | null)?.dataset.focusKey;
		};
		openDetails('Daily Driver').querySelector<HTMLElement>('.model-router-details-facts a')!.focus();
		// The details are drawn again, with another link.
		listModels(model('claude-sonnet', 'Sonnet'));
		const link = focused();
		unlistModel('daily');
		unlistModel('broken');
		const emptyButton = container.querySelector<HTMLElement>('.management-modal-collection-message .monaco-button')!;
		emptyButton.focus();
		listModels(model('claude-sonnet-later', 'Sonnet Later'));
		const kept = { focused: focused(), sameButton: container.querySelector('.management-modal-collection-message .monaco-button') === emptyButton };
		// Its buttons go once there is a router to list.
		listModels(model('model-router:team', 'Team', { modelRouterRoutes: [] }));
		assert.deepStrictEqual({ link, kept, afterListing: focused() }, { link: 'file', kept: { focused: 'Create with Agent', sameButton: true }, afterListing: 'search' });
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

	test('a router the agent warns about opens in the form when its file reads as a router, and its only route needs no when', async () => {
		const { container, fileService, button, type, shows, rowAction } = createWidget();
		const file = URI.file('/home/.agents/model-routers/broken.model-router.yaml');
		await fileService.writeFile(file, VSBuffer.fromString('version: 1\ndescription: Haiku.\nroutes:\n  - model: claude-haiku\n    guidance: Keep answers short.\n'));
		rowAction('Edit broken').click();
		await shows(() => !!container.querySelector('.model-router-form'));
		type('Router description', 'Haiku for everything.');
		const written = Event.toPromise(fileService.onDidRunOperation);
		button('Save').click();
		await written;
		assert.strictEqual((await fileService.readFile(file)).value.toString(), 'version: 1\ndescription: Haiku for everything.\nroutes:\n  - model: claude-haiku\n    guidance: Keep answers short.\n');
	});

	test('a router whose file has unsaved changes in an editor is not opened in the form', async () => {
		const { container, fileService, nextError, rowAction } = createWidget(true);
		const file = URI.file('/home/.agents/model-routers/daily-driver.model-router.yaml');
		const content = 'version: 1\ndescription: d\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n';
		await fileService.writeFile(file, VSBuffer.fromString(content));
		const notOpened = nextError();
		rowAction('Edit Daily Driver').click();
		assert.deepStrictEqual({ error: await notOpened, form: !!container.querySelector('.model-router-form'), content: (await fileService.readFile(file)).value.toString() }, {
			error: 'Daily Driver could not be opened to edit. daily-driver.model-router.yaml has unsaved changes in an editor. Save or revert them first.',
			form: false,
			content,
		});
	});
});
