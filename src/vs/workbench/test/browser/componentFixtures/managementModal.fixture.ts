/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { ITableContextMenuEvent, ITableRenderer } from '../../../../base/browser/ui/table/table.js';
import { Switch } from '../../../../base/browser/ui/toggle/switch.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IListService, ListService } from '../../../../platform/list/browser/listService.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ManagementModalRowControls, ManagementModalWidget } from '../../../browser/managementModal/managementModal.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from './fixtureUtils.js';

/** A skill an agent can use, as a neutral sample collection for the management modal. */
interface ISampleSkill {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly source: 'Workspace' | 'User' | 'Built-in';
	readonly provider: string;
	/** Days since it was last used, or undefined when it never was. */
	readonly lastUsedDaysAgo: number | undefined;
	enabled: boolean;
}

const sampleSkills: readonly ISampleSkill[] = [
	{ id: 'release-notes', name: 'Release notes', description: 'Drafts release notes from the merged pull requests since the last tag.', source: 'Workspace', provider: 'GitHub', lastUsedDaysAgo: 1, enabled: true },
	{ id: 'accessibility-review', name: 'Accessibility review', description: 'Checks changed UI for names, roles, focus order and contrast.', source: 'User', provider: 'Local', lastUsedDaysAgo: 3, enabled: true },
	{ id: 'test-planner', name: 'Test planner', description: 'Turns a change into numbered test scenarios with expected results.', source: 'User', provider: 'Local', lastUsedDaysAgo: undefined, enabled: false },
	{ id: 'issue-triage', name: 'Issue triage', description: 'Labels new issues and suggests an owner from the code they mention.', source: 'Workspace', provider: 'GitHub', lastUsedDaysAgo: 0, enabled: true },
	{ id: 'css-audit', name: 'CSS audit', description: 'Finds selectors that match outside their component and slow style recalculation.', source: 'Built-in', provider: 'Local', lastUsedDaysAgo: 12, enabled: true },
	{ id: 'api-docs', name: 'API docs', description: 'Writes doc comments for exported functions that have none.', source: 'Built-in', provider: 'Local', lastUsedDaysAgo: 30, enabled: false },
	{ id: 'commit-message', name: 'Commit message', description: 'Summarizes staged changes in the repository\'s commit style.', source: 'User', provider: 'GitHub', lastUsedDaysAgo: 2, enabled: true },
];

/** Thousands of rows, for scrolling and sorting performance. */
function longCollection(): ISampleSkill[] {
	const sources: ISampleSkill['source'][] = ['Workspace', 'User', 'Built-in'];
	return Array.from({ length: 2000 }, (_, index) => ({
		id: `skill-${index}`,
		name: `Skill ${String(index + 1).padStart(4, '0')}`,
		description: 'A sample skill.',
		source: sources[index % 3],
		provider: index % 2 ? 'Local' : 'GitHub',
		lastUsedDaysAgo: index % 5 === 0 ? undefined : index % 40,
		enabled: index % 4 !== 0,
	}));
}

function lastUsedLabel(skill: ISampleSkill): string {
	return skill.lastUsedDaysAgo === undefined ? 'Never' : skill.lastUsedDaysAgo === 0 ? 'Today' : skill.lastUsedDaysAgo === 1 ? 'Yesterday' : `${skill.lastUsedDaysAgo} days ago`;
}

const actionsMenu = new MenuId('ManagementModalFixtureActions');
CommandsRegistry.registerCommand('managementModalFixture.createSkill', () => { });
CommandsRegistry.registerCommand('managementModalFixture.browse', () => { });
MenuRegistry.appendMenuItem(actionsMenu, { command: { id: 'managementModalFixture.browse', title: 'Browse Marketplace' }, group: 'navigation', order: 1 });
MenuRegistry.appendMenuItem(actionsMenu, { command: { id: 'managementModalFixture.createSkill', title: 'Create Skill' }, group: 'navigation', order: 2 });

interface ICellTemplate {
	readonly cell: HTMLElement;
	readonly disposables: DisposableStore;
}

class SkillCellRenderer implements ITableRenderer<ISampleSkill, ICellTemplate> {
	readonly templateId: string;

	constructor(private readonly column: 'name' | 'source' | 'lastUsed' | 'enabled', private readonly controls: ManagementModalRowControls) {
		this.templateId = `skill-${column}`;
	}

	renderTemplate(container: HTMLElement): ICellTemplate {
		return { cell: dom.append(container, dom.$('.management-modal-cell')), disposables: new DisposableStore() };
	}

	renderElement(skill: ISampleSkill, _index: number, template: ICellTemplate): void {
		template.disposables.clear();
		dom.clearNode(template.cell);
		if (this.column === 'enabled') {
			const toggle = template.disposables.add(new Switch({ ariaLabel: `Turn on ${skill.name}`, checked: skill.enabled, title: false }));
			template.cell.appendChild(toggle.domNode);
			template.disposables.add(this.controls.register(skill.id, toggle.domNode));
			return;
		}
		template.cell.textContent = this.column === 'name' ? skill.name : this.column === 'source' ? skill.source : lastUsedLabel(skill);
	}

	disposeElement(_skill: ISampleSkill, _index: number, template: ICellTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: ICellTemplate): void {
		template.disposables.dispose();
	}
}

type FixtureState = 'default' | 'sorted' | 'filtered' | 'details' | 'empty' | 'loading' | 'notice' | 'page' | 'form' | 'long';

async function render(ctx: ComponentFixtureContext, state: FixtureState, width = 1100): Promise<void> {
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = '560px';
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IContextKeyService, ContextKeyService);
			reg.define(IMenuService, MenuService);
			reg.defineInstance(IConfigurationService, new TestConfigurationService());
			reg.define(IListService, ListService);
		},
	});
	const contextMenuService = instantiationService.get(IContextMenuService);
	const contextViewService = instantiationService.get(IContextViewService);
	const skills = state === 'empty' || state === 'loading' ? [] : state === 'long' ? longCollection() : sampleSkills.map(skill => ({ ...skill }));
	const controls = new ManagementModalRowControls();
	const detailsStore = ctx.disposableStore.add(new DisposableStore());
	let scope = 'all';

	const showMenu = (skill: ISampleSkill, anchor: ITableContextMenuEvent<ISampleSkill>['anchor'], onHide?: () => void) => contextMenuService.showContextMenu({
		getAnchor: () => anchor,
		getActions: () => [
			toAction({ id: 'open', label: 'Open Skill', run: () => { } }),
			toAction({ id: 'duplicate', label: 'Duplicate', run: () => { } }),
			toAction({ id: 'delete', label: 'Delete', run: () => { } }),
		],
		onHide,
	});

	const created = ctx.disposableStore.add(instantiationService.createInstance(ManagementModalWidget<ISampleSkill>, ctx.container, {
		navigation: {
			ariaLabel: 'Skill sections',
			initial: state === 'page' ? 'recent' : 'all',
			items: [
				{ kind: 'page', id: 'recent', label: 'Recent activity', icon: Codicon.history, className: 'skills-recent-page' },
				{ kind: 'separator' },
				{ kind: 'collection', id: 'all', label: 'All skills', icon: Codicon.sparkle, showsCount: true },
				{ kind: 'collection', id: 'Workspace', label: 'Workspace', icon: Codicon.folder, showsCount: true },
				{ kind: 'collection', id: 'User', label: 'User', icon: Codicon.account, showsCount: true },
				{ kind: 'collection', id: 'Built-in', label: 'Built-in', icon: Codicon.package, showsCount: true },
			],
		},
		filterBar: {
			ariaLabel: 'Skill filters',
			items: [
				{
					kind: 'segments', ariaLabel: 'Filter skills by state', initial: 'all', segments: [
						{ id: 'all', label: 'All', description: 'Every skill' },
						{ id: 'enabled', label: 'Enabled', description: 'Skills agents can use' },
						{ id: 'disabled', label: 'Disabled', description: 'Skills that are turned off' },
					]
				},
				{ kind: 'facet', id: 'provider', allLabel: 'All providers' },
				{ kind: 'notices' },
				{ kind: 'search', placeholder: 'Search skills', ariaLabel: 'Search skills' },
			],
		},
		actions: { menuId: actionsMenu, ariaLabel: 'Skill actions' },
		table: {
			ariaLabel: 'Skills. Columns: Name, Source, Last used, Enabled.',
			columnHeadersLabel: 'Skill columns',
			defaultSort: { column: 'name', descending: false },
			columns: [
				{
					id: 'name', label: 'Name', weight: 0.4, minimumWidth: 180, renderer: new SkillCellRenderer('name', controls),
					sort: { compare: (a, b, descending) => (descending ? -1 : 1) * a.name.localeCompare(b.name), ascendingLabel: 'A to Z', descendingLabel: 'Z to A' },
				},
				{
					id: 'source', label: 'Source', weight: 0.25, minimumWidth: 120, renderer: new SkillCellRenderer('source', controls),
					sort: { compare: (a, b, descending) => (descending ? -1 : 1) * a.source.localeCompare(b.source) || a.name.localeCompare(b.name), ascendingLabel: 'A to Z', descendingLabel: 'Z to A' },
				},
				{
					id: 'lastUsed', label: 'Last used', weight: 0.25, minimumWidth: 120, renderer: new SkillCellRenderer('lastUsed', controls),
					sort: {
						compare: (a, b, descending) => {
							const order = (a.lastUsedDaysAgo ?? Number.MAX_SAFE_INTEGER) - (b.lastUsedDaysAgo ?? Number.MAX_SAFE_INTEGER);
							return (descending ? 1 : -1) * order || a.name.localeCompare(b.name);
						},
						ascendingLabel: 'oldest first', descendingLabel: 'newest first', defaultDescending: true,
					},
				},
				{ id: 'enabled', label: 'Enabled', weight: 0.1, minimumWidth: 72, renderer: new SkillCellRenderer('enabled', controls) },
			],
			getId: skill => skill.id,
			getAriaLabel: skill => `${skill.name}. ${skill.source}. Last used ${lastUsedLabel(skill)}. ${skill.enabled ? 'On' : 'Off'}.`,
			getKeyboardNavigationLabel: skill => skill.name,
			rowControls: controls,
			rowActions: {
				width: 64,
				getActions: skill => [
					{ id: 'open', icon: Codicon.goToFile, label: 'Open Skill', ariaLabel: `Open ${skill.name}`, enabled: true, run: () => { } },
					{ id: 'more', icon: Codicon.ellipsis, label: 'More Actions', ariaLabel: `More actions for ${skill.name}`, enabled: true, run: anchor => showMenu(skill, anchor) },
				],
			},
			showContextMenu: (skill, anchor, onHide) => showMenu(skill, anchor, onHide),
		},
		details: {
			ariaLabel: 'Skill details',
			getTitle: skill => skill.name,
			getIcon: () => Codicon.sparkle,
			render: skill => {
				detailsStore.clear();
				const content = created.detailsContent;
				dom.clearNode(content);
				const description = dom.append(content, dom.$('p'));
				description.textContent = skill.description;
				description.style.margin = '0 0 var(--vscode-spacing-size160)';
				const facts = dom.append(content, dom.$('dl'));
				facts.style.display = 'grid';
				facts.style.gridTemplateColumns = 'max-content 1fr';
				facts.style.gap = 'var(--vscode-spacing-size60) var(--vscode-spacing-size160)';
				facts.style.margin = '0';
				for (const [label, value] of [['Source', skill.source], ['Provider', skill.provider], ['Last used', lastUsedLabel(skill)]]) {
					const term = dom.append(facts, dom.$('dt'));
					term.textContent = label;
					term.style.color = 'var(--vscode-descriptionForeground)';
					const definition = dom.append(facts, dom.$('dd'));
					definition.textContent = value;
					definition.style.margin = '0';
				}
			},
			clear: () => detailsStore.clear(),
		},
		form: { cancelLabel: 'Cancel' },
		panelWidthStorageKey: 'managementModalFixture.panelWidth',
		renderPage: (_id, container) => {
			const store = new DisposableStore();
			dom.append(container, dom.$('p')).textContent = 'Release notes ran on the main branch today. Issue triage labeled four issues yesterday.';
			store.add(toDisposable(() => dom.clearNode(container)));
			return store;
		},
		hasItem: id => skills.some(skill => skill.id === id),
	}));

	const titles: Record<string, [string, string]> = {
		recent: ['Recent activity', 'What your skills did lately, newest first.'],
		all: ['All skills', 'Skills give agents instructions and tools for a kind of task.'],
		Workspace: ['Workspace', 'Skills stored in this workspace.'],
		User: ['User', 'Skills in your user profile, for every workspace.'],
		'Built-in': ['Built-in', 'Skills that ship with the product.'],
	};
	const renderRows = () => {
		const [title, description] = titles[created.navigationId] ?? titles.all;
		created.setTitle(title, description);
		const query = created.searchValue.trim().toLocaleLowerCase();
		const provider = created.getFacet('provider');
		created.setFacetValues('provider', [...new Set(skills.map(skill => skill.provider))]);
		const inScope = skills.filter(skill => scope === 'all' || skill.source === scope);
		const segment = created.segmentId;
		const rows = inScope.filter(skill => (segment === 'all' || skill.enabled === (segment === 'enabled'))
			&& (!provider || skill.provider === provider)
			&& (!query || skill.name.toLocaleLowerCase().includes(query) || skill.description.toLocaleLowerCase().includes(query)));
		created.setSegmentCounts({ all: inScope.length, enabled: inScope.filter(skill => skill.enabled).length, disabled: inScope.filter(skill => !skill.enabled).length });
		for (const id of ['all', 'Workspace', 'User', 'Built-in']) {
			const count = skills.filter(skill => id === 'all' || skill.source === id).length;
			created.updateNavigationItem(id, { count: String(count), ariaLabel: `${titles[id][0]}, ${count} skills` });
		}
		created.setRows(rows);
		created.setCollectionStatus(`${rows.length} skills found`);
	};
	ctx.disposableStore.add(created.onDidChangeNavigation(id => {
		if (id !== 'recent') {
			scope = id;
		}
		renderRows();
	}));
	ctx.disposableStore.add(created.onDidChangeFilter(() => renderRows()));
	created.selectNavigation(created.navigationId);

	switch (state) {
		case 'sorted':
			created.sortBy('lastUsed');
			break;
		case 'filtered':
			created.setSegment('enabled');
			created.searchValue = 'review';
			break;
		case 'details':
			// As if someone opened the row: it's selected beside its details.
			created.openDetails('accessibility-review');
			created.revealRow('accessibility-review');
			break;
		case 'empty':
			created.setCollectionMessage({ kind: 'empty', title: 'No skills yet', description: 'Skills give agents instructions and tools for a kind of task. Create one, or browse the marketplace.', actions: [toAction({ id: 'create', label: 'Create Skill', run: () => { } }), toAction({ id: 'browse', label: 'Browse Marketplace', run: () => { } })] });
			break;
		case 'loading':
			created.setNotices([{ severity: 'progress', text: 'Loading skills...', details: 'Loading skills from your workspace, your profile and the marketplace.' }]);
			created.setCollectionMessage({ kind: 'loading', title: 'Loading skills...' });
			break;
		case 'notice':
			created.setNotices([{ severity: 'warning', text: 'The marketplace is unavailable', details: 'Skills from the marketplace can\'t be listed right now. Check your connection, then try again.' }]);
			break;
		case 'form': {
			created.openDetails('release-notes');
			created.revealRow('release-notes');
			const form = created.openForm('Edit Release notes');
			if (form) {
				const name = ctx.disposableStore.add(new InputBox(form.container, contextViewService, { ariaLabel: 'Name', inputBoxStyles: defaultInputBoxStyles }));
				name.value = 'Release notes';
				const save = ctx.disposableStore.add(new Button(form.container, { ...defaultButtonStyles }));
				save.label = 'Save';
			}
			break;
		}
	}
	created.layout();
}

export default defineThemedFixtureGroup({
	Default: defineComponentFixture({ labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: ctx => render(ctx, 'default') }),
	Sorted: defineComponentFixture({ render: ctx => render(ctx, 'sorted') }),
	Filtered: defineComponentFixture({ render: ctx => render(ctx, 'filtered') }),
	DetailsOpen: defineComponentFixture({ labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: ctx => render(ctx, 'details') }),
	Empty: defineComponentFixture({ render: ctx => render(ctx, 'empty') }),
	Loading: defineComponentFixture({ render: ctx => render(ctx, 'loading') }),
	Notice: defineComponentFixture({ render: ctx => render(ctx, 'notice') }),
	CustomPage: defineComponentFixture({ render: ctx => render(ctx, 'page') }),
	DraftForm: defineComponentFixture({ render: ctx => render(ctx, 'form') }),
	Narrow: defineComponentFixture({ render: ctx => render(ctx, 'details', 600) }),
	LongCollection: defineComponentFixture({ render: ctx => render(ctx, 'long') }),
});
