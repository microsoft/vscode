/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/modelRoutersWidget.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ITableRenderer } from '../../../../../base/browser/ui/table/table.js';
import { Action, IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, disposeIfDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ModelRouterSkillName } from '../../../../../platform/agentHost/common/modelRouterConfig.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../platform/agentHost/common/agent.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { createManagementModalIconButton, IManagementModalRowAction, ManagementModalWidget } from '../../../../browser/managementModal/managementModal.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { startCopilotChatWithPrompt } from '../agentSessions/copilotChatPrompt.js';
import { IChatWidgetService } from '../chat.js';
import { getRouteSettingsLabel } from '../widget/input/modelPicker/modelPickerRouterDetails.js';
import { ModelRouterForm } from './modelRouterForm.js';
import { createModelRoutersActionViewItem, IModelRoutersToolbarContext, ModelRoutersCanWriteFilesContext, ModelRoutersToolbarMenu } from './modelRoutersActions.js';
import type { ModelRouterOpenResult } from './modelRoutersEditorInput.js';
import { IOpenedModelRouter, IModelRouterItem, ModelRoutersViewModel } from './modelRoutersViewModel.js';

const $ = DOM.$;
/** The one place the page shows: every router of this window's own Copilot agent. */
const ALL_ROUTERS = 'all';

/**
 * Makes `viewport` scroll with the workbench's scrollbar, which sits in the page's right padding rather than over
 * what the page holds. `sync` brings the scrollbar up to date once the viewport, or what it holds, has changed size.
 */
function appendScrollable(parent: HTMLElement, viewport: HTMLElement, className: string, store: DisposableStore): { readonly element: HTMLElement; sync(): void } {
	const scrollable = store.add(new DomScrollableElement(viewport, { horizontal: ScrollbarVisibility.Hidden, vertical: ScrollbarVisibility.Auto, useShadows: false, className }));
	parent.appendChild(scrollable.getDomNode());
	// The viewport still scrolls natively, by touch, by the paging keys and to reveal the focus; the stylesheet hides its native scrollbar.
	viewport.style.overflowY = 'auto';
	// The scrollbar follows where the browser scrolled to. Measuring first would put back an offset that a shorter page no longer has.
	const sync = () => {
		const scrollTop = viewport.scrollTop;
		scrollable.scanDomNode();
		scrollable.setScrollPosition({ scrollTop });
	};
	store.add(DOM.addDisposableListener(viewport, DOM.EventType.SCROLL, sync));
	return { element: scrollable.getDomNode(), sync };
}

/** The models a router's routes run on, each said once, in the order of its routes. */
function getModelsLabel(item: IModelRouterItem): string {
	return [...new Set(item.routes.map(route => route.model))].join(', ');
}

function getRouteCountLabel(item: IModelRouterItem): string | undefined {
	return item.routes.length === 1
		? localize('modelRouters.routeCountOne', "1 route")
		: item.routes.length ? localize('modelRouters.routeCount', "{0} routes", item.routes.length) : undefined;
}

/** Says of the first of several routes that a chat runs on it when no route clearly fits. */
function getFallbackNote(item: IModelRouterItem, index: number): string | undefined {
	return index === 0 && item.routes.length > 1 ? localize('modelRouters.routeFallback', "Used when no route clearly fits") : undefined;
}

/** What a route runs on, such as "Claude Opus · High". A route without a name is named after its model, which is then not said twice. */
function getRouteModelLabel(item: IModelRouterItem, index: number): string {
	const route = item.routes[index];
	return [route.name ? route.model : undefined, getRouteSettingsLabel(route)].filter(isDefined).join(' \u00b7 ');
}

/** A router as a screen reader says its row: its name, how many routes it has and what they run on, then what it is for and what is wrong with it. */
function getRouterAriaLabel(item: IModelRouterItem): string {
	const count = getRouteCountLabel(item);
	const models = getModelsLabel(item);
	const routes = count && models ? localize({ key: 'modelRouters.routesOnModels', comment: ['{0} is a number of routes, such as "2 routes", and {1} a list of model names'] }, "{0} on {1}", count, models) : count;
	const switching = item.switching === 'auto' ? localize('modelRouters.accessibleSwitchingOn', "Route switching on") : undefined;
	const head = [item.name, routes, switching].filter(isDefined).join('. ');
	const tail = [item.description, item.warning].filter(Boolean).join(' ');
	return tail ? `${head}. ${tail}` : head;
}

/** A route as a screen reader says it: its name, what it runs on and when it is used. */
function getRouteAriaLabel(item: IModelRouterItem, index: number): string {
	const route = item.routes[index];
	return [route.name ?? route.model, getFallbackNote(item, index), getRouteModelLabel(item, index) || undefined, route.when].filter(isDefined).join('. ');
}

interface IModelRouterCellTemplate {
	readonly cell: HTMLElement;
	readonly elementDisposables: DisposableStore;
}

/** A cell of a router's row: its name with a mark when the agent warns about it, the models its routes run on, or how many routes it has. */
class ModelRouterCellRenderer implements ITableRenderer<IModelRouterItem, IModelRouterCellTemplate> {
	readonly templateId: string;

	constructor(private readonly column: 'name' | 'models' | 'routes', private readonly hoverService: IHoverService) {
		this.templateId = `modelRouter.${column}`;
	}

	renderTemplate(container: HTMLElement): IModelRouterCellTemplate {
		return { cell: DOM.append(container, $('.management-modal-cell.model-router-cell')), elementDisposables: new DisposableStore() };
	}

	renderElement(item: IModelRouterItem, _index: number, template: IModelRouterCellTemplate): void {
		template.elementDisposables.clear();
		DOM.clearNode(template.cell);
		if (this.column === 'routes') {
			template.cell.textContent = String(item.routes.length);
			return;
		}
		if (this.column === 'name' && item.hasWarning) {
			const icon = DOM.append(template.cell, renderIcon(Codicon.warning));
			icon.classList.add('model-router-warning-icon');
			icon.setAttribute('aria-hidden', 'true');
		}
		const text = this.column === 'name' ? item.name : getModelsLabel(item);
		DOM.append(template.cell, $('span', undefined, text));
		// A cell cut short says the rest when it is hovered, and a name says what the agent warns about.
		const hover = this.column === 'name' && item.warning ? item.warning : text;
		if (hover) {
			template.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(template.cell, { content: hover }));
		}
	}

	disposeElement(_item: IModelRouterItem, _index: number, template: IModelRouterCellTemplate): void {
		template.elementDisposables.clear();
	}

	disposeTemplate(template: IModelRouterCellTemplate): void {
		template.elementDisposables.dispose();
	}
}

/** What the routers get from the editor that shows them. */
interface IModelRoutersWidgetHost {
	/**
	 * Gets the editor out of the way of what the routers open next, such as a chat, which a modal editor
	 * would cover. Resolves to false when the editor stays where it is, and the routers then open nothing.
	 */
	beforeNavigate(): Promise<boolean>;

	/** Opens a router's file beside the editor, so that a modal editor that shows the routers lists it as a tab. */
	openFile(file: URI): Promise<void>;
}


/**
 * The model routers of this window's own Copilot agent as a table, with the one that is picked beside it, and the
 * form for a new one. The view model has what it shows and does; the editor that shows it is its host.
 */
export class ModelRoutersWidget extends Disposable {

	readonly element = $('.model-routers-widget');

	private readonly viewModel: ModelRoutersViewModel;
	/** Holds the table, and is hidden while the form shows in its place. */
	private readonly listPage: HTMLElement;
	private readonly modal: ManagementModalWidget<IModelRouterItem>;
	/** What the details of the picked router hold, until another is picked or they close. */
	private readonly details = this._register(new MutableDisposable<DisposableStore>());
	/** Takes the place of the list while a router is being entered or changed. */
	private readonly formPage: HTMLElement;
	private readonly form = this._register(new MutableDisposable<DisposableStore>());
	private openForm: ModelRouterForm | undefined;
	/** The file of the router the form is changing. */
	private formFile: URI | undefined;
	/** Counts the forms asked for, so that a router read for one that is no longer wanted is dropped. */
	private formRequest = 0;
	/** Counts the menus asked for, so that one asked for later is not covered by a router's that had to read its file first. */
	private menuRequest = 0;
	/** What the page says in place of the table, which is said again only when it changes: saying it anew takes the focus from its buttons. */
	private message: 'empty' | 'noMatches' | undefined;

	constructor(
		private readonly host: IModelRoutersWidgetHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IDialogService private readonly dialogService: IDialogService,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();
		const viewModel = this.viewModel = this._register(instantiationService.createInstance(ModelRoutersViewModel));
		const name = localize('modelRouters.title', "Custom Copilot Fusion");
		const byName = (a: IModelRouterItem, b: IModelRouterItem) => a.name.localeCompare(b.name);

		this.listPage = DOM.append(this.element, $('.model-routers-list'));
		this.modal = this._register(instantiationService.createInstance(ManagementModalWidget<IModelRouterItem>, this.listPage, {
			className: 'model-routers-modal',
			initializeContext: contextKeyService => ModelRoutersCanWriteFilesContext.bindTo(contextKeyService).set(viewModel.canWriteFiles),
			// The routers are all the page lists, so it has nowhere else to go.
			navigation: {
				ariaLabel: name,
				initial: ALL_ROUTERS,
				items: [{ kind: 'collection', id: ALL_ROUTERS, label: name, icon: Codicon.typeHierarchySub }],
			},
			filterBar: {
				ariaLabel: localize('modelRouters.filters', "Search"),
				items: [{ kind: 'search', placeholder: localize('modelRouters.search', "Search Custom Copilot Fusions"), ariaLabel: localize('modelRouters.search', "Search Custom Copilot Fusions") }],
			},
			actions: {
				menuId: ModelRoutersToolbarMenu,
				ariaLabel: localize('modelRouters.actions', "Custom Copilot Fusion Actions"),
				menuOptions: { arg: this.getToolbarContext() },
				// The menu beside the buttons is asked for after any router menu that is still reading its file, which then does not open over it.
				actionViewItemProvider: (action, options, scopedInstantiationService) => createModelRoutersActionViewItem(action, options, scopedInstantiationService, () => { this.menuRequest++; }),
			},
			table: {
				ariaLabel: localize('modelRouters.listLabel', "Custom Copilot Fusions. Columns: Name, Models, Routes."),
				columnHeadersLabel: localize('modelRouters.columnHeaders', "Custom Copilot Fusion Columns"),
				defaultSort: { column: 'name', descending: false },
				rowHeight: 32,
				columns: [
					{
						id: 'name', label: localize('modelRouters.columnName', "Name"), weight: 0.3, minimumWidth: 160, renderer: new ModelRouterCellRenderer('name', hoverService),
						sort: {
							compare: (a, b, descending) => (descending ? -1 : 1) * byName(a, b),
							ascendingLabel: localize('modelRouters.sortAToZ', "A to Z"), descendingLabel: localize('modelRouters.sortZToA', "Z to A"),
						},
					},
					{ id: 'models', label: localize('modelRouters.columnModels', "Models"), weight: 0.55, minimumWidth: 160, renderer: new ModelRouterCellRenderer('models', hoverService) },
					{
						id: 'routes', label: localize('modelRouters.columnRoutes', "Routes"), weight: 0.15, minimumWidth: 80, renderer: new ModelRouterCellRenderer('routes', hoverService),
						sort: {
							// Routers with as many routes stay in the order of their names, whichever way the count is sorted.
							compare: (a, b, descending) => (descending ? -1 : 1) * (a.routes.length - b.routes.length) || byName(a, b),
							ascendingLabel: localize('modelRouters.sortFewest', "fewest first"), descendingLabel: localize('modelRouters.sortMost', "most first"),
						},
					},
				],
				getId: item => item.id,
				getAriaLabel: getRouterAriaLabel,
				getKeyboardNavigationLabel: item => item.name,
				rowActions: { width: 64, getActions: item => this.getRowActions(item) },
				showContextMenu: (item, anchor, onHide) => { this.showRouterMenu(item, anchor, onHide).catch(onUnexpectedError); },
			},
			details: {
				ariaLabel: localize('modelRouters.details', "Custom Copilot Fusion Details"),
				getTitle: item => item.name,
				getIcon: (item): ThemeIcon => item.hasWarning ? Codicon.warning : Codicon.typeHierarchySub,
				render: item => this.renderDetails(item),
				clear: () => this.details.clear(),
			},
			form: { icon: Codicon.edit, cancelLabel: localize('modelRouters.cancelForm', "Cancel") },
			panelWidthStorageKey: 'chat.modelRouters.detailsWidth',
			hasItem: id => viewModel.routers.some(router => router.id === id),
		}));
		this.modal.setTitle(name, localize('modelRouters.description', "A Custom Copilot Fusion picks the model for each chat from routes you write, such as Claude for building and GPT for reviews. A decision model reads your message and picks the route."));
		this._register(this.modal.onDidChangeFilter(() => this.render()));

		this.formPage = DOM.append(this.element, $('.model-routers-form-page'));
		this.formPage.style.display = 'none';

		this._register(viewModel.onDidChange(() => this.render()));
		this.modal.selectNavigation(ALL_ROUTERS);
		this.render();
	}

	layout(height: number, width: number): void {
		this.element.style.height = `${height}px`;
		this.element.style.width = `${width}px`;
		if (this.openForm) {
			this.openForm.layout();
		} else {
			this.modal.layout();
		}
	}

	focus(): void {
		if (this.openForm) {
			this.openForm.focus();
		} else {
			this.modal.focus();
		}
	}

	/** Whether the form for a router is showing in place of the routers. */
	get isShowingForm(): boolean {
		return !!this.openForm;
	}

	/** The routers that are listed, which a search narrows down, each with its routes, as text. */
	getAccessibilityContent(): string {
		const routers = this.modal.visibleRows;
		return [
			localize('modelRouters.title', "Custom Copilot Fusion"),
			...(routers.length ? [] : [this.getEmptyTitle()]),
			...routers.flatMap(item => [
				getRouterAriaLabel(item),
				...item.routes.map((_route, index) => getRouteAriaLabel(item, index)),
			]),
		].join('\n\n');
	}

	private getEmptyTitle(): string {
		return this.modal.searchValue.trim()
			? localize('modelRouters.noMatches', "No Matching Custom Copilot Fusions")
			: localize('modelRouters.none', "No Custom Copilot Fusions Yet");
	}

	/** What the buttons beside the page's title do. */
	private getToolbarContext(): IModelRoutersToolbarContext {
		return {
			createWithAgent: () => this.runModelRouterSkill(localize({ key: 'modelRouters.createRequest', comment: ['The user finishes the sentence, so it ends with a colon and a space.'] }, "Create a router: ")),
			createFromRecentChats: () => this.runModelRouterSkill(localize('modelRouters.createFromChatsRequest', "Create a router. Look at my recent chats to see what kinds of work I do, and suggest routes for them.")),
			createManually: () => this.showForm(undefined),
		};
	}

	private render(): void {
		if (this.form.value) {
			return;
		}
		const query = this.modal.searchValue.trim();
		const routers = this.viewModel.search(query);
		this.modal.setRows(routers);
		this.modal.setCollectionStatus(localize('modelRouters.found', "{0} found", routers.length));
		const message = routers.length ? undefined : query ? 'noMatches' : 'empty';
		if (message === this.message) {
			return;
		}
		this.message = message;
		const focused = DOM.getActiveElement();
		const hadFocus = DOM.isAncestor(focused, this.listPage);
		if (message === undefined) {
			this.modal.setCollectionMessage(undefined);
		} else if (message === 'noMatches') {
			this.modal.setCollectionMessage({
				kind: 'noMatches',
				title: this.getEmptyTitle(),
				description: localize('modelRouters.noMatchesDetail', "Try a different search."),
				actions: [toAction({
					id: 'modelRouters.clearSearch', label: localize('modelRouters.clearSearch', "Clear Search"), run: () => {
						this.modal.searchValue = '';
						this.render();
						this.modal.focusSearch();
					},
				})],
			});
		} else {
			const context = this.getToolbarContext();
			this.modal.setCollectionMessage({
				kind: 'empty',
				title: this.getEmptyTitle(),
				description: localize('modelRouters.noneDetail', "Say which model to use for which kind of work, and the agent writes the routes with you."),
				actions: [
					toAction({ id: 'modelRouters.emptyCreateWithAgent', label: localize('modelRouters.createWithAgent', "Create with Agent"), run: () => { context.createWithAgent().catch(onUnexpectedError); } }),
					// The routers of a remote agent are files on its machine, which only a chat with the skill can write.
					...(this.viewModel.canWriteFiles ? [toAction({ id: 'modelRouters.emptyCreateManually', label: localize('modelRouters.createManually', "Create Manually"), run: () => context.createManually() })] : []),
				],
			});
		}
		// A button of what the page said before can't keep the focus once it is gone.
		if (hadFocus && !focused?.isConnected) {
			this.modal.focus();
		}
	}

	/** The buttons at the end of a router's row: the way to change it, then its menu. A router without a file has none. */
	private getRowActions(item: IModelRouterItem): IManagementModalRowAction[] {
		if (!item.file) {
			return [];
		}
		// A router whose file is not on this machine is changed in a chat.
		const edit: IManagementModalRowAction = this.viewModel.canEdit(item)
			? { id: 'edit', icon: Codicon.edit, label: localize('modelRouters.rowEdit', "Edit"), ariaLabel: localize('modelRouters.editTooltip', "Edit {0}", item.name), enabled: true, run: () => { this.openRouter(item).catch(onUnexpectedError); } }
			: { id: 'editWithAI', icon: Codicon.sparkle, label: localize('modelRouters.rowEditWithAI', "Edit with AI"), ariaLabel: localize('modelRouters.editWithAITooltip', "Edit {0} with AI", item.name), enabled: true, run: () => { this.editWithAI(item).catch(onUnexpectedError); } };
		return [
			edit,
			{ id: 'more', icon: Codicon.ellipsis, label: localize('modelRouters.rowMore', "More Actions"), ariaLabel: localize('modelRouters.moreActions', "More Actions for {0}", item.name), enabled: true, run: anchor => { this.showRouterMenu(item, anchor).catch(onUnexpectedError); } },
		];
	}

	/**
	 * A router beside the table: the ways to change it, what the agent warns about, what it is for, each of its
	 * routes, whether its chats can move to another route, and its file.
	 */
	private renderDetails(item: IModelRouterItem): void {
		const store = this.details.value = new DisposableStore();
		const content = this.modal.detailsContent;
		DOM.clearNode(content);

		if (item.file) {
			const actions = DOM.append(content, $('.model-router-details-actions'));
			const button = (key: string, icon: ThemeIcon, label: string, run: () => Promise<unknown>) => {
				const element = store.add(new Button(actions, { ...defaultButtonStyles, secondary: true, supportIcons: true }));
				element.label = `$(${icon.id}) ${label}`;
				store.add(element.onDidClick(() => { run().catch(onUnexpectedError); }));
				// Drawn again as the agent reads the file, a button that has the focus keeps it.
				this.modal.trackDetailsFocus(key, element.element);
			};
			if (this.viewModel.canEdit(item)) {
				button('edit', Codicon.edit, localize('modelRouters.rowEdit', "Edit"), () => this.openRouter(item));
			}
			button('editWithAI', Codicon.sparkle, localize('modelRouters.rowEditWithAI', "Edit with AI"), () => this.editWithAI(item));
			if (item.hasWarning) {
				button('fix', Codicon.sparkle, localize('modelRouters.fix', "Fix with AI"), () => this.fixWithAI(item));
			}
			const more = createManagementModalIconButton(actions, this.hoverService, localize('modelRouters.moreActions', "More Actions for {0}", item.name), Codicon.ellipsis, store);
			store.add(more.onDidClick(() => { this.showRouterMenu(item, more.element).catch(onUnexpectedError); }));
			this.modal.trackDetailsFocus('more', more.element);
		}

		if (item.warning) {
			const warning = DOM.append(content, $('p.model-router-details-warning'));
			DOM.append(warning, renderIcon(Codicon.warning)).setAttribute('aria-hidden', 'true');
			DOM.append(warning, $('span', undefined, item.warning));
		}
		if (item.description) {
			DOM.append(content, $('p.model-router-details-description', undefined, item.description));
		}

		if (item.routes.length) {
			const heading = DOM.append(content, $('h3.model-router-details-heading', undefined, localize('modelRouters.routes', "Routes")));
			DOM.append(heading, $('span.model-router-details-count', { 'aria-hidden': 'true' }, String(item.routes.length)));
			const routes = DOM.append(content, $('ul.model-router-details-routes', { 'aria-label': getRouteCountLabel(item) ?? '' }));
			item.routes.forEach((route, index) => {
				const row = DOM.append(routes, $('li.model-router-details-route'));
				const title = DOM.append(row, $('.model-router-details-route-title'));
				DOM.append(title, $('span.model-router-details-route-name', undefined, route.name ?? route.model));
				const note = getFallbackNote(item, index);
				if (note) {
					DOM.append(title, $('span.model-router-details-route-note', undefined, note));
				}
				const model = getRouteModelLabel(item, index);
				if (model) {
					DOM.append(row, $('.model-router-details-route-model', undefined, model));
				}
				if (route.when) {
					DOM.append(row, $('p.model-router-details-route-when', undefined, route.when));
				}
			});
		}

		if (item.switching === undefined && !item.file) {
			return;
		}
		DOM.append(content, $('h3.model-router-details-heading', undefined, localize('modelRouters.detailsHeading', "Details")));
		const facts = DOM.append(content, $('dl.model-router-details-facts'));
		if (item.switching !== undefined) {
			const on = item.switching === 'auto';
			DOM.append(facts, $('dt', undefined, localize('modelRouters.switching', "Route switching")));
			const value = DOM.append(facts, $('dd'));
			DOM.append(value, $('span', undefined, on ? localize('modelRouters.switchingOn', "On") : localize('modelRouters.switchingOff', "Off")));
			DOM.append(value, $('p.model-router-details-fact-note', undefined, on
				? localize('modelRouters.switchingOnNote', "A message that starts other work moves the chat to the route that fits it, so the model can change from one message to the next.")
				: localize('modelRouters.switchingOffNote', "A chat keeps the route and model picked for its first message.")));
		}
		if (item.file) {
			DOM.append(facts, $('dt', undefined, localize('modelRouters.file', "File")));
			const value = DOM.append(facts, $('dd'));
			store.add(this.instantiationService.createInstance(Link, value, { label: this.labelService.getUriLabel(item.file), href: item.file.toString(), title: localize('modelRouters.openFileTitle', "Open {0}", basename(item.file)) }, {
				opener: () => { this.openRouterFile(item).catch(onUnexpectedError); },
			}));
			// The link is all its cell holds.
			if (DOM.isHTMLElement(value.firstElementChild)) {
				this.modal.trackDetailsFocus('file', value.firstElementChild);
			}
		}
	}

	/** Shows the form in place of the list, for the router read from its file or for a new one. */
	private showForm(existing: IOpenedModelRouter | undefined): void {
		this.formRequest++;
		const store = this.form.value = new DisposableStore();
		DOM.clearNode(this.formPage);
		const viewport = $('.model-routers-form-viewport');
		const { sync } = appendScrollable(this.formPage, viewport, 'model-routers-form-scrollable', store);
		const form = this.openForm = store.add(this.instantiationService.createInstance(ModelRouterForm, viewport, this.viewModel, existing));
		this.formFile = existing?.file;
		// The form grows as routes are added and as its fields wrap, and shrinks with the page.
		const resizeObserver = store.add(new DOM.DisposableResizeObserver('ModelRoutersWidget.form', sync, DOM.getWindow(this.formPage)));
		store.add(resizeObserver.observe(viewport));
		store.add(resizeObserver.observe(form.element));
		store.add(form.onDidCancel(() => this.hideForm()));
		store.add(form.onDidSave(file => {
			this.hideForm();
			status(existing ? localize('modelRouters.saved', "Saved {0}", basename(file)) : localize('modelRouters.created', "Created {0}", basename(file)));
		}));
		this.listPage.style.display = 'none';
		this.formPage.style.display = '';
		form.focus();
	}

	private hideForm(): void {
		this.formRequest++;
		this.openForm = undefined;
		this.formFile = undefined;
		this.form.clear();
		DOM.clearNode(this.formPage);
		this.formPage.style.display = 'none';
		this.listPage.style.display = '';
		this.render();
		this.focus();
	}

	/** A router's menu: changing it here or in its file, what the model router skill can do with it, then deleting it. A router without a file has none. */
	private async showRouterMenu(item: IModelRouterItem, anchor: ReturnType<IContextMenuDelegate['getAnchor']>, onHide?: () => void): Promise<void> {
		if (!item.file) {
			return;
		}
		const menuRequest = ++this.menuRequest;
		const formRequest = this.formRequest;
		// A router the agent warns about can have a file with errors, which the form can't show. Open File and Fix with AI put it right.
		const canEdit = this.viewModel.canEdit(item) && (!item.hasWarning || await this.viewModel.readsAsRouter(item));
		// Another menu, or the form, was asked for while the file was read.
		if (menuRequest !== this.menuRequest || formRequest !== this.formRequest || this._store.isDisposed) {
			return;
		}
		const action = (id: string, label: string, run: () => Promise<void>): IAction => new Action(id, label, undefined, true, run);
		const open = [action('modelRouter.openFile', localize('modelRouters.openFile', "Open File"), () => this.openRouterFile(item))];
		if (canEdit) {
			open.unshift(action('modelRouter.edit', localize('modelRouters.edit', "Edit..."), () => this.editRouter(item)));
		}
		const withSkill = [action('modelRouter.editWithAI', localize('modelRouters.editWithAI', "Edit with AI..."), () => this.editWithAI(item))];
		if (item.hasWarning) {
			withSkill.push(action('modelRouter.fix', localize('modelRouters.fix', "Fix with AI"), () => this.fixWithAI(item)));
		}
		// A router whose file has errors can be deleted too.
		const remove = this.viewModel.canEdit(item) ? [action('modelRouter.delete', localize('modelRouters.delete', "Delete"), () => this.deleteRouter(item))] : [];
		const actions = Separator.join(open, withSkill, remove);
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
			onHide: () => {
				disposeIfDisposable(actions);
				onHide?.();
			},
		});
	}

	/** Starts a chat that changes a router with the model router skill, for the user to say what to change. */
	private editWithAI(item: IModelRouterItem): Promise<void> {
		return this.runModelRouterSkill(localize({ key: 'modelRouters.editRequest', comment: ['{0} is a file name. The user finishes the sentence, so it ends with a comma and a space.'] }, "In {0}, ", item.file ? basename(item.file) : item.name), item);
	}

	/** Starts a chat that puts right what the agent warns about in a router. */
	private fixWithAI(item: IModelRouterItem): Promise<void> {
		return this.runModelRouterSkill(localize({ key: 'modelRouters.fixRequest', comment: ['{0} is a file name'] }, "Fix {0}", item.file ? basename(item.file) : item.name), item);
	}

	/** Deletes a router's file once the user agrees. The row goes once the agent has read its folder again. */
	private async deleteRouter(item: IModelRouterItem): Promise<void> {
		if (!item.file) {
			return;
		}
		const { confirmed } = await this.dialogService.confirm({
			message: localize('modelRouters.deleteConfirm', "Are you sure you want to delete '{0}'?", item.name),
			detail: localize('modelRouters.deleteDetail', "This action cannot be undone."),
			primaryButton: localize('modelRouters.deleteButton', "Delete"),
			type: 'warning',
		});
		if (!confirmed) {
			return;
		}
		try {
			await this.viewModel.deleteRouter(item);
			// The row goes only once the agent has read its folder again.
			status(localize('modelRouters.deleted', "Deleted {0}", item.name));
		} catch (error) {
			this.notificationService.error(localize('modelRouters.deleteFailed', "{0} could not be deleted. {1}", item.name, getErrorMessage(error)));
		}
	}

	/**
	 * Starts a chat with the model router skill, followed by `request` when there is one. A chat about a router
	 * starts on the model that router falls back to, not on the router it is about.
	 */
	private async runModelRouterSkill(request: string, item?: IModelRouterItem): Promise<void> {
		if (await this.host.beforeNavigate()) {
			// The routers are this window's own Copilot agent's, whichever agent the session that is showing has.
			await startCopilotChatWithPrompt(`/${ModelRouterSkillName} ${request}`, !!this.environmentService.isSessionsWindow, this.commandService, this.chatWidgetService, COPILOT_CLI_AGENT_PROVIDER_ID, item && this.viewModel.getTuningModel(item));
		}
	}

	/**
	 * Opens the router that `file` defines, as Enter on its row does, and says what came of it. A form that is
	 * showing stays, as it can hold what the user typed, and so do the routers when none of them is that file's.
	 */
	async openRouterOfFile(file: URI): Promise<ModelRouterOpenResult> {
		if (this.form.value) {
			return isEqual(this.formFile, file) ? { kind: 'form' } : this.blockedByForm();
		}
		const item = this.viewModel.routers.find(router => isEqual(router.file, file));
		return item ? this.openRouter(item) : this.blocked(localize('modelRouters.notListed', "{0} is not one of the model routers listed here.", basename(file)));
	}

	private blockedByForm(): ModelRouterOpenResult {
		return this.blocked(localize('modelRouters.formOpen', "Save or cancel the model router that is open first."));
	}

	private blocked(reason: string): ModelRouterOpenResult {
		this.notificationService.info(reason);
		return { kind: 'blocked', reason };
	}

	/** What Edit does: the router opens in the form, or as its file when the form cannot change it. */
	private async openRouter(item: IModelRouterItem): Promise<ModelRouterOpenResult> {
		if (!this.viewModel.canEdit(item)) {
			await this.openRouterFile(item);
			return { kind: 'file' };
		}
		const error = await this.readForForm(item);
		// A router the agent warns about can have a file that does not read as one, which is opened to be put right.
		if (error !== undefined && item.hasWarning) {
			await this.openRouterFile(item);
			return { kind: 'file' };
		}
		this.showEditError(item, error);
		return error === undefined ? { kind: 'form' } : { kind: 'blocked', reason: error };
	}

	private async editRouter(item: IModelRouterItem): Promise<void> {
		this.showEditError(item, await this.readForForm(item));
	}

	private showEditError(item: IModelRouterItem, error: string | undefined): void {
		if (error !== undefined) {
			this.notificationService.error(localize('modelRouters.editFailed', "{0} could not be opened to edit. {1}", item.name, error));
		}
	}

	/** Reads a router's file and shows it in the form. Resolves to what is wrong when the file cannot be read as a router. */
	private async readForForm(item: IModelRouterItem): Promise<string | undefined> {
		const request = ++this.formRequest;
		let read: IOpenedModelRouter | undefined;
		let problem: string | undefined;
		try {
			read = await this.viewModel.readRouter(item);
		} catch (error) {
			problem = getErrorMessage(error);
		}
		// Another form was asked for, or the routers were closed, while the file was read: what was read is dropped, and so is what went wrong with it.
		if (request !== this.formRequest || this._store.isDisposed) {
			return undefined;
		}
		if (read) {
			this.showForm(read);
		}
		return problem;
	}

	private async openRouterFile(item: IModelRouterItem): Promise<void> {
		if (item.file) {
			await this.host.openFile(item.file);
		}
	}
}
