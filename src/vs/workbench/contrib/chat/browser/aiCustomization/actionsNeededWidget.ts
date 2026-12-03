/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import { ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateResult } from '../../common/customizationHarnessService.js';
import { IAICustomizationManagementSectionWidget } from './aiCustomizationManagementSectionRegistry.js';
import { CUSTOMIZATION_GROUP_HEADER_HEIGHT, CustomizationGroupHeaderRenderer, ICustomizationGroupHeaderEntry } from './customizationGroupHeaderRenderer.js';
import { asTreeRenderer, customizationTreeStyles, getCustomizationTreeAriaLabel, getCustomizationTreeContentHeight } from './customizationTree.js';
import { getPluginUpdateSpec, IPluginUpdatesService } from './pluginUpdatesService.js';

interface IPluginUpdateEntry {
	readonly type: 'plugin-update';
	readonly id: string;
	readonly check: ICustomizationPluginUpdateCheck;
}

type ActionsNeededTreeEntry = IPluginUpdateEntry | ICustomizationGroupHeaderEntry;

interface IPluginUpdateTemplate {
	readonly name: HTMLElement;
	readonly description: HTMLElement;
	readonly button: Button;
	readonly store: DisposableStore;
	readonly elementStore: DisposableStore;
}

const UPDATES_GROUP_ID = 'pluginUpdates';
const UNKNOWN_GROUP_ID = 'pluginUpdatesUnknown';

/**
 * Lists work that needs the user's attention, starting with installed plugins that have updates
 * available from their marketplaces.
 */
export class ActionsNeededWidget extends Disposable implements IAICustomizationManagementSectionWidget {
	readonly element = DOM.$('.mcp-list-widget.actions-needed-widget');
	private readonly header: HTMLElement;
	private readonly search: InputBox;
	private readonly checkButton: Button;
	private readonly updateAllButton: Button;
	private readonly message: HTMLElement;
	private readonly treeContainer: HTMLElement;
	private readonly tree: WorkbenchObjectTree<ActionsNeededTreeEntry>;
	private readonly hoverDelegate = this._register(createInstantHoverDelegate());
	private readonly collapsedGroups = new Set<string>();
	private readonly pending = new Set<string>();
	private updatingAll = false;
	private visible = true;
	private height = 0;
	private width = 0;

	private readonly _onDidChangeItemCount = this._register(new Emitter<number>());
	readonly onDidChangeItemCount = this._onDidChangeItemCount.event;

	constructor(
		container: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@IPluginUpdatesService private readonly pluginUpdatesService: IPluginUpdatesService,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextViewService contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		container.appendChild(this.element);
		this.header = DOM.append(this.element, DOM.$('.section-title-header'));
		const titleRow = DOM.append(this.header, DOM.$('.section-title-row'));
		DOM.append(titleRow, DOM.$('h2.section-title', {}, localize('actionsNeeded.title', "Actions Needed")));
		const actions = DOM.append(titleRow, DOM.$('.section-title-actions'));
		this.checkButton = this._register(new Button(actions, { ...defaultButtonStyles, secondary: true, small: true, hoverDelegate: this.hoverDelegate }));
		this.checkButton.label = localize('actionsNeeded.checkForUpdates', "Check for Updates");
		this._register(this.checkButton.onDidClick(() => { void this.checkForUpdates(); }));
		this.updateAllButton = this._register(new Button(actions, { ...defaultButtonStyles, small: true, hoverDelegate: this.hoverDelegate }));
		this.updateAllButton.label = localize('actionsNeeded.updateAll', "Update All");
		this._register(this.updateAllButton.onDidClick(() => { void this.updateAll(); }));
		DOM.append(this.header, DOM.$('p.section-title-description', {}, localize('actionsNeeded.description', "Review items that need your attention, such as plugin updates.")));

		const searchRow = DOM.append(this.element, DOM.$('.list-search-and-button-container'));
		const searchContainer = DOM.append(searchRow, DOM.$('.list-search-container'));
		this.search = this._register(new InputBox(searchContainer, contextViewService, { inputBoxStyles: defaultInputBoxStyles, placeholder: localize('actionsNeeded.search', "Search actions..."), ariaLabel: localize('actionsNeeded.searchLabel', "Search actions") }));
		this._register(this.search.onDidChange(() => this.render()));
		this.message = DOM.append(this.element, DOM.$('.actions-needed-message'));
		this.message.setAttribute('role', 'status');
		this.treeContainer = DOM.append(this.element, DOM.$('.mcp-list-container.customization-tree-container'));

		const renderer: IListRenderer<IPluginUpdateEntry, IPluginUpdateTemplate> = {
			templateId: 'pluginUpdate',
			renderTemplate: row => {
				row.classList.add('actions-needed-list-item');
				const text = DOM.append(row, DOM.$('.actions-needed-list-item-text'));
				const name = DOM.append(text, DOM.$('.actions-needed-list-item-name'));
				const description = DOM.append(text, DOM.$('.actions-needed-list-item-description'));
				const store = new DisposableStore();
				const elementStore = store.add(new DisposableStore());
				const button = store.add(new Button(DOM.append(row, DOM.$('.actions-needed-list-item-actions')), { ...defaultButtonStyles, secondary: true, small: true, hoverDelegate: this.hoverDelegate }));
				button.label = localize('actionsNeeded.update', "Update");
				// Keep Enter and Space on the button from also acting on the row.
				store.add(DOM.addDisposableListener(button.element, DOM.EventType.KEY_DOWN, event => {
					if (event.key === 'Enter' || event.key === ' ') {
						event.stopPropagation();
					}
				}));
				return { name, description, button, store, elementStore };
			},
			renderElement: (entry, _index, template) => {
				template.elementStore.clear();
				const { check } = entry;
				template.name.textContent = check.name;
				template.description.textContent = this.describe(check);
				template.button.element.style.display = check.updateAvailable && !check.error ? '' : 'none';
				template.button.enabled = !this.updatingAll && !this.pending.has(entry.id);
				template.button.element.setAttribute('aria-label', localize('actionsNeeded.updateAria', "Update {0}", check.name));
				template.elementStore.add(template.button.onDidClick(() => { void this.updateOne(entry); }));
				template.elementStore.add(this.hoverService.setupDelayedHoverAtMouse(template.description, { content: this.describe(check) }));
			},
			disposeElement: (_entry, _index, template) => template.elementStore.clear(),
			disposeTemplate: template => template.store.dispose(),
		};
		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<ActionsNeededTreeEntry>, 'ActionsNeeded', this.treeContainer,
			{ getHeight: entry => entry.type === 'group-header' ? CUSTOMIZATION_GROUP_HEADER_HEIGHT : 48, getTemplateId: entry => entry.type === 'group-header' ? 'actionsNeededGroup' : 'pluginUpdate' },
			[asTreeRenderer(new CustomizationGroupHeaderRenderer('actionsNeededGroup', hoverService)), asTreeRenderer(renderer)],
			{
				identityProvider: { getId: entry => `${entry.type}:${entry.id}` },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('actionsNeeded.listLabel', "Actions needed"),
					getAriaLabel: entry => entry.type === 'group-header' ? getCustomizationTreeAriaLabel(entry.label, entry.count, entry.collapsed) : `${entry.check.name}. ${this.describe(entry.check)}`,
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: entry => entry.type === 'group-header' ? entry.label : entry.check.name },
				overrideStyles: customizationTreeStyles,
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				indent: 8,
				renderIndentGuides: RenderIndentGuides.None,
				hideTwistiesOfChildlessElements: false,
			},
		));
		this._register(this.tree.onDidChangeCollapseState(event => {
			const element = event.node.element;
			if (element?.type === 'group-header') {
				element.collapsed = event.node.collapsed;
				if (event.node.collapsed) {
					this.collapsedGroups.add(element.id);
				} else {
					this.collapsedGroups.delete(element.id);
				}
				this.tree.rerender(element);
			}
		}));
		this._register(this.tree.onDidOpen(event => {
			const entry = event.element;
			if (entry?.type === 'plugin-update' && entry.check.updateAvailable && !entry.check.error) {
				void this.updateOne(entry);
			}
		}));
		this._register(autorun(reader => {
			this.pluginUpdatesService.state.read(reader);
			this.render();
		}));
		const observer = this._register(new DOM.DisposableResizeObserver('ActionsNeededWidget', () => this.relayout(), DOM.getWindow(this.element)));
		this._register(observer.observe(this.header));
	}

	private describe(check: ICustomizationPluginUpdateCheck): string {
		if (check.error) {
			return localize('actionsNeeded.unknown', "{0} · Couldn't check for updates: {1}", check.marketplace, check.error);
		}
		if (check.installedVersion && check.latestVersion) {
			return localize('actionsNeeded.versions', "{0} · {1} → {2}", check.marketplace, check.installedVersion, check.latestVersion);
		}
		if (check.latestVersion) {
			return localize('actionsNeeded.latest', "{0} · Version {1} available", check.marketplace, check.latestVersion);
		}
		return localize('actionsNeeded.available', "{0} · Update available", check.marketplace);
	}

	private getEntries(): { readonly updates: readonly IPluginUpdateEntry[]; readonly unknown: readonly IPluginUpdateEntry[] } {
		const entries = this.pluginUpdatesService.state.get().checks
			.filter(check => check.error || check.updateAvailable)
			.filter(check => customizationSearchMatchesAny(this.search.value, [check.name, check.marketplace]))
			.map((check): IPluginUpdateEntry => ({ type: 'plugin-update', id: getPluginUpdateSpec(check), check }));
		return {
			updates: entries.filter(entry => !entry.check.error),
			unknown: entries.filter(entry => !!entry.check.error),
		};
	}

	private render(): void {
		const state = this.pluginUpdatesService.state.get();
		const { updates, unknown } = this.getEntries();
		const groups: { element: ICustomizationGroupHeaderEntry; collapsible: true; collapsed: boolean; children: { element: IPluginUpdateEntry }[] }[] = [];
		const addGroup = (id: string, label: string, description: string, icon: typeof Codicon.extensions, entries: readonly IPluginUpdateEntry[]) => {
			if (entries.length) {
				const collapsed = this.collapsedGroups.has(id);
				groups.push({ element: { type: 'group-header', id, label, icon, count: entries.length, isFirst: groups.length === 0, description, collapsed }, collapsible: true, collapsed, children: entries.map(element => ({ element })) });
			}
		};
		addGroup(UPDATES_GROUP_ID, localize('actionsNeeded.pluginUpdates', "Plugin Updates"), localize('actionsNeeded.pluginUpdatesDescription', "Installed plugins with a newer version in their marketplace."), Codicon.extensions, updates);
		addGroup(UNKNOWN_GROUP_ID, localize('actionsNeeded.unknownGroup', "Couldn't Check"), localize('actionsNeeded.unknownGroupDescription', "Installed plugins whose update availability is unknown."), Codicon.warning, unknown);
		this.tree.setChildren(null, groups);

		const hasUpdates = this.pluginUpdatesService.updatesAvailable.get().length > 0;
		this.checkButton.enabled = !!state.provider && !state.loading && !this.updatingAll;
		this.updateAllButton.enabled = !!state.provider && hasUpdates && !this.updatingAll;
		const text = !state.provider
			? localize('actionsNeeded.unsupported', "Plugin updates aren't available for the selected agent.")
			: state.error
				? localize('actionsNeeded.checkFailed', "Couldn't check for plugin updates: {0}", state.error)
				: state.loading
					? localize('actionsNeeded.checking', "Checking for plugin updates...")
					: groups.length ? ''
						: this.search.value ? localize('actionsNeeded.noMatches', "No matching actions.") : localize('actionsNeeded.empty', "No actions needed. Installed plugins are up to date with their cached marketplace catalogs.");
		this.message.textContent = text;
		this.message.style.display = text ? '' : 'none';
		this._onDidChangeItemCount.fire(updates.length);
		this.relayout();
	}

	private async checkForUpdates(): Promise<void> {
		await this.run(async () => {
			await this.pluginUpdatesService.check(true);
			const count = this.pluginUpdatesService.updatesAvailable.get().length;
			status(count === 1
				? localize('actionsNeeded.checkedOne', "1 plugin update available.")
				: localize('actionsNeeded.checkedMany', "{0} plugin updates available.", count));
		});
	}

	private async updateOne(entry: IPluginUpdateEntry): Promise<void> {
		if (this.updatingAll || this.pending.has(entry.id)) {
			return;
		}
		this.pending.add(entry.id);
		this.render();
		try {
			await this.run(async () => this.report(await this.pluginUpdatesService.update([entry.check])));
		} finally {
			this.pending.delete(entry.id);
			this.render();
		}
	}

	private async updateAll(): Promise<void> {
		if (this.updatingAll) {
			return;
		}
		this.updatingAll = true;
		this.render();
		try {
			await this.run(async () => this.report(await this.pluginUpdatesService.update()));
		} finally {
			this.updatingAll = false;
			this.render();
		}
	}

	private report(results: readonly ICustomizationPluginUpdateResult[]): void {
		const failures = results.filter(result => !result.success);
		if (failures.length) {
			throw new Error(failures.map(failure => localize('actionsNeeded.updateFailed', "{0}: {1}", failure.name, failure.error ?? localize('actionsNeeded.unknownError', "Unknown error"))).join('; '));
		}
		const updated = results.filter(result => result.success).length;
		status(updated === 1
			? localize('actionsNeeded.updatedOne', "Updated 1 plugin.")
			: localize('actionsNeeded.updatedMany', "Updated {0} plugins.", updated));
	}

	private async run(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (error) {
			this.notificationService.error(getErrorMessage(error));
		}
	}

	getAccessibilityContent(): string {
		const { updates, unknown } = this.getEntries();
		return [
			localize('actionsNeeded.title', "Actions Needed"),
			...[...updates, ...unknown].map(entry => `${entry.check.name}. ${this.describe(entry.check)}`),
			this.message.textContent,
		].filter(Boolean).join('\n\n');
	}

	fireItemCount(): void {
		this._onDidChangeItemCount.fire(this.getEntries().updates.length);
	}

	setSearchQuery(query: string): void {
		this.search.value = query;
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			this.relayout();
		}
	}

	focus(): void {
		this.search.focus();
	}

	layout(dimension: DOM.Dimension): void {
		this.height = dimension.height;
		this.width = dimension.width;
		this.relayout();
	}

	private relayout(): void {
		if (this.visible && this.height > 0) {
			this.search.layout();
			this.tree.layout(getCustomizationTreeContentHeight(this.element, this.treeContainer, this.height), this.width);
		}
	}
}
