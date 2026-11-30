/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, Dimension, getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { Action } from '../../../../../base/common/actions.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, dirname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { getActionBarActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { listErrorForeground, listWarningForeground } from '../../../../../platform/theme/common/colors/listColors.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { ITreeViewsDnDService } from '../../../../../editor/common/services/treeViewsDndService.js';
import { TreeViewsDnDService } from '../../../../../editor/common/services/treeViewsDnd.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { EditorInputCapabilities, EditorsOrder, IEditorPartOptions, IToolbarActions, Verbosity } from '../../../../common/editor.js';
import { EditorGroupModel } from '../../../../common/editor/editorGroupModel.js';
import { EDITOR_GROUP_HEADER_NO_TABS_BACKGROUND, EDITOR_GROUP_HEADER_TABS_BACKGROUND } from '../../../../common/theme.js';
import { DEFAULT_EDITOR_PART_OPTIONS, IEditorGroupMenuIds, IEditorGroupsView, IEditorGroupView, IEditorPartsView } from '../../../../browser/parts/editor/editor.js';
import { BreadcrumbsService, IBreadcrumbsService } from '../../../../browser/parts/editor/breadcrumbs.js';
import { EditorTitleControl } from '../../../../browser/parts/editor/editorTitleControl.js';
import { IDecorationData, IDecorationsProvider, IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { DecorationsService } from '../../../../services/decorations/browser/decorationsService.js';
import '../../../../services/themes/browser/modernTabColorCustomizations.js';
import { INotebookDocumentService, NotebookDocumentWorkbenchService } from '../../../../services/notebook/common/notebookDocumentService.js';
import { IOutlineService } from '../../../../services/outline/browser/outline.js';
import { LayoutSettings, ModernUIEditorTabStyle } from '../../../../services/layout/browser/layoutService.js';
import { TestContextService } from '../../../common/workbenchTestServices.js';
import { workbenchInstantiationService } from '../../workbenchTestServices.js';
import { CHAT_PART_OPTIONS } from '../../../../contrib/chatWindow/browser/chatWindow.js';
import { ComponentFixtureContext, createEditorServices, createTextModel, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureCondition } from '../fixtureUtils.js';
import '../../../../contrib/modernUI/browser/media/tabs.css';
import '../../../../contrib/modernUI/browser/media/editorBorder.css';
import '../../../../contrib/modernUI/browser/connectedEditorTabs.js';
import '../../../../contrib/welcomeGettingStarted/browser/media/gettingStarted.css';

// ============================================================================
// Fixture editor input
// ============================================================================

interface IFixtureEditorInputOptions {
	readonly typeId?: string;
	readonly name?: string;
	readonly dirty?: boolean;
	readonly capabilities?: EditorInputCapabilities;
	readonly icon?: ThemeIcon | URI;
}

/**
 * A lightweight {@link EditorInput} used purely to populate the tab bar for
 * screenshot fixtures. It never resolves a real editor pane; it only provides
 * the label, description (folder path), icon and dirty state that the tab bar
 * renders.
 */
class FixtureEditorInput extends EditorInput {

	constructor(
		readonly resource: URI,
		private readonly _options: IFixtureEditorInputOptions = {}
	) {
		super();
	}

	override get typeId(): string { return this._options.typeId ?? 'workbench.editors.fixtureEditorInput'; }
	override get editorId(): string | undefined { return this.typeId; }

	override get capabilities(): EditorInputCapabilities {
		return this._options.capabilities ?? EditorInputCapabilities.None;
	}

	override getName(): string {
		return this._options.name ?? basename(this.resource);
	}

	/**
	 * Returns a distinct parent-folder label per {@link Verbosity}, matching how
	 * real resource editor inputs vary their description. `MultiEditorTabsControl`
	 * maps `labelFormat` (short/medium/long) to a verbosity, so distinct values
	 * here are what make the label-format fixtures differ.
	 */
	override getDescription(verbosity: Verbosity = Verbosity.MEDIUM): string | undefined {
		const parent = dirname(this.resource);
		if (parent.path === '/' || parent.path === '.' || parent.path === '') {
			return undefined;
		}
		switch (verbosity) {
			case Verbosity.SHORT:
				return basename(parent); // containing folder name
			case Verbosity.LONG:
				return parent.path; // full absolute path
			case Verbosity.MEDIUM:
			default:
				return parent.path.replace(/^\//, ''); // path relative to root
		}
	}

	override getIcon(): ThemeIcon | URI | undefined {
		return this._options.icon;
	}

	override isDirty(): boolean {
		return !!this._options.dirty;
	}
}

// ============================================================================
// Editor specs used to populate the group model
// ============================================================================

interface IEditorSpec {
	readonly resource: URI;
	readonly typeId?: string;
	readonly name?: string;
	readonly dirty?: boolean;
	readonly icon?: ThemeIcon | URI;
	readonly capabilities?: EditorInputCapabilities;
	readonly pinned?: boolean;
	readonly sticky?: boolean;
	readonly active?: boolean;
	/** Include this editor in the multi-selection (the active editor is always selected). */
	readonly selected?: boolean;
}

function file(path: string): URI {
	return URI.file(path);
}

/** A varied set of editors: different input kinds, file names and folder paths. */
function defaultEditorSpecs(): IEditorSpec[] {
	return [
		{ resource: file('/project/src/app/main.ts'), icon: ThemeIcon.fromId(Codicon.symbolFile.id), sticky: true, pinned: true },
		{ resource: file('/project/src/app/index.ts'), pinned: true },
		{ resource: file('/project/README.md'), icon: ThemeIcon.fromId(Codicon.markdown.id), pinned: true },
		{ resource: file('/project/package.json'), icon: ThemeIcon.fromId(Codicon.json.id), pinned: true, dirty: true, active: true },
		{ resource: URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }), typeId: 'workbench.editors.untitledFixture', icon: ThemeIcon.fromId(Codicon.file.id), pinned: false /* preview */ },
		{ resource: file('/project/.vscode/settings.json'), icon: ThemeIcon.fromId(Codicon.settingsGear.id), pinned: true },
		{ resource: file('/project/src/app/components/button.tsx'), pinned: true },
		{ resource: file('/project/tests/app/main.test.ts'), pinned: true },
	];
}

/** A larger set of editors, useful for wrapping / scrollbar / label variants. */
function manyEditorSpecs(activeIndex = 0): IEditorSpec[] {
	const names = [
		'main.ts', 'index.ts', 'button.tsx', 'input.tsx', 'list.tsx', 'tree.tsx',
		'model.ts', 'service.ts', 'view.ts', 'controller.ts', 'utils.ts', 'types.ts',
		'app.css', 'theme.css', 'README.md', 'package.json',
	];
	return names.map((name, index) => ({
		resource: file(`/project/src/module${index % 4}/${name}`),
		pinned: true,
		active: index === activeIndex,
		dirty: index % 5 === 0,
	}));
}

/** Sticky (pinned) editors to show the sticky tab styling. */
function stickyEditorSpecs(): IEditorSpec[] {
	return [
		{ resource: file('/project/src/app/main.ts'), icon: ThemeIcon.fromId(Codicon.symbolFile.id), sticky: true, pinned: true },
		{ resource: file('/project/README.md'), icon: ThemeIcon.fromId(Codicon.markdown.id), sticky: true, pinned: true },
		{ resource: file('/project/package.json'), icon: ThemeIcon.fromId(Codicon.json.id), sticky: true, pinned: true },
		{ resource: file('/project/src/app/index.ts'), pinned: true, active: true },
		{ resource: file('/project/src/app/components/button.tsx'), pinned: true },
	];
}

/** Editors with several tabs in the multi-selection (active + additional selected). */
function multiSelectEditorSpecs(): IEditorSpec[] {
	return [
		{ resource: file('/project/src/app/main.ts'), icon: ThemeIcon.fromId(Codicon.symbolFile.id), pinned: true, selected: true },
		{ resource: file('/project/src/app/index.ts'), pinned: true },
		{ resource: file('/project/README.md'), icon: ThemeIcon.fromId(Codicon.markdown.id), pinned: true, selected: true },
		{ resource: file('/project/package.json'), icon: ThemeIcon.fromId(Codicon.json.id), pinned: true, dirty: true, active: true, selected: true },
		{ resource: file('/project/src/app/components/button.tsx'), pinned: true },
		{ resource: file('/project/tests/app/main.test.ts'), pinned: true, selected: true },
	];
}

/** Editors with very long names/paths to exercise tab-label truncation and ellipsis. */
function longLabelEditorSpecs(): IEditorSpec[] {
	return [
		{ resource: file('/project/src/features/authentication/providers/veryLongAuthenticationProviderImplementation.ts'), pinned: true, active: true },
		{ resource: file('/project/src/features/authentication/providers/anotherExtremelyLongProviderFactoryModule.ts'), pinned: true },
		{ resource: file('/project/documentation/architecture/decisions/0001-use-a-really-long-descriptive-file-name.md'), icon: ThemeIcon.fromId(Codicon.markdown.id), pinned: true },
	];
}

/** Chats with long titles, as the tabs of a chat window's chat part show them, each with its status icon. */
function longChatTitleEditorSpecs(): IEditorSpec[] {
	const chat = (path: string) => URI.from({ scheme: 'fixture-chat', path });
	return [
		{ resource: chat('/1'), name: 'Chat Windows', icon: ThemeIcon.fromId(Codicon.gitPullRequest.id), pinned: true, active: true },
		{ resource: chat('/2'), name: 'Bug: Changes pill shows wrong chat\'s diffs; canvas error', icon: ThemeIcon.fromId(Codicon.gitPullRequest.id), pinned: true },
		{ resource: chat('/3'), name: 'Fix #346721: workspace child of a no-workspace session', icon: ThemeIcon.fromId(Codicon.copilot.id), pinned: true },
	];
}

// ============================================================================
// File decorations
// ============================================================================

/**
 * Deterministic file decorations (badge letter + color) keyed by resource path.
 * These drive the resource-label badges/colors that the `decorations` setting
 * toggles — dirty state alone only affects the separate modified-tab indicator.
 */
const FIXTURE_DECORATIONS = new Map<string, IDecorationData>([
	['/project/package.json', { weight: 10, letter: 'M', color: listWarningForeground, tooltip: 'Modified', bubble: false }],
	['/project/src/app/main.ts', { weight: 20, letter: '2', color: listErrorForeground, tooltip: '2 problems', bubble: false }],
	['/project/src/app/index.ts', { weight: 20, letter: 'U', color: listWarningForeground, tooltip: 'Untracked', bubble: false }],
]);

function registerFixtureDecorations(decorationsService: IDecorationsService, store: DisposableStore): void {
	const provider: IDecorationsProvider = {
		label: 'Fixture Decorations',
		onDidChange: Event.None,
		provideDecorations(uri: URI, _token: CancellationToken): IDecorationData | undefined {
			return FIXTURE_DECORATIONS.get(uri.path);
		},
	};
	store.add(decorationsService.registerDecorationsProvider(provider));
}

// ============================================================================
// Editor-title toolbar actions
// ============================================================================

function createFixtureEditorTitleActions(store: DisposableStore, menuId: MenuId): IToolbarActions {
	if (menuId !== MenuId.EditorTitle) {
		return { primary: [], secondary: [] };
	}

	return {
		primary: [
			store.add(new Action(
				'fixture.splitEditorRight',
				localize('fixtureSplitEditorRight', "Split Editor Right"),
				ThemeIcon.asClassName(Codicon.splitHorizontal)
			))
		],
		secondary: [
			store.add(new Action(
				'fixture.openEditor',
				localize('fixtureOpenEditor', "Open Editor..."),
				ThemeIcon.asClassName(Codicon.goToFile)
			))
		]
	};
}

// ============================================================================
// Rendering
// ============================================================================

export interface IEditorTabsFixtureOptions {
	readonly modernUI: boolean;
	readonly partOptions?: Partial<IEditorPartOptions>;
	readonly editorTabStyle?: ModernUIEditorTabStyle;
	readonly editors?: IEditorSpec[];
	readonly breadcrumbs?: {
		readonly filePath?: 'on' | 'off' | 'last';
		readonly icons?: boolean;
	};
	readonly width?: number;
	/** Whether this group is the active group. Inactive groups exercise the
	 *  `alwaysShowEditorActions` filtering and unfocused tab styling. */
	readonly active?: boolean;
	readonly showHeader?: boolean;
	readonly useModernUITabs?: boolean;
	readonly reserveHeaderSpace?: boolean;
	readonly headerWidth?: number;
	readonly headerMenuIds?: IEditorGroupMenuIds;
	readonly layoutActionsMenu?: MenuId;
	readonly editorContents?: string;
	readonly activeTabClipping?: 'left' | 'right' | 'left-shoulder' | 'right-shoulder';
}

function createPartOptions(overrides?: Partial<IEditorPartOptions>): IEditorPartOptions {
	return {
		...DEFAULT_EDITOR_PART_OPTIONS,
		hasIcons: true,
		...overrides,
	};
}

function populateModel(model: EditorGroupModel, specs: IEditorSpec[], disposableStore: DisposableStore): void {
	// Open sticky editors first so their indices stay at the front.
	const ordered = [...specs].sort((a, b) => (a.sticky === b.sticky) ? 0 : a.sticky ? -1 : 1);
	const inputBySpec = new Map<IEditorSpec, FixtureEditorInput>();
	for (const [index, spec] of ordered.entries()) {
		const input = disposableStore.add(new FixtureEditorInput(spec.resource, {
			typeId: spec.typeId,
			name: spec.name,
			dirty: spec.dirty,
			icon: spec.icon,
			capabilities: spec.capabilities,
		}));
		inputBySpec.set(spec, input);
		model.openEditor(input, {
			index,
			pinned: spec.pinned ?? true,
			sticky: spec.sticky,
			active: spec.active,
		});
	}

	// Apply multi-selection: the active editor plus any additionally selected ones.
	const inactiveSelected = ordered.filter(spec => spec.selected && !spec.active).map(spec => inputBySpec.get(spec)!);
	if (inactiveSelected.length && model.activeEditor) {
		model.setSelection(model.activeEditor, inactiveSelected);
	}
}

export function renderEditorTabsFixture(ctx: ComponentFixtureContext, options: IEditorTabsFixtureOptions): void {
	const { container, disposableStore, theme, fileIconTheme } = ctx;

	const width = options.width ?? 820;
	const isGroupActive = options.active ?? true;
	const partOptions = createPartOptions(options.partOptions);

	const configurationService = new TestConfigurationService();
	configurationService.setUserConfiguration('breadcrumbs', {
		enabled: Boolean(options.breadcrumbs),
		filePath: options.breadcrumbs?.filePath ?? 'on',
		symbolPath: 'off',
		icons: options.breadcrumbs?.icons ?? true,
	});
	configurationService.setUserConfiguration(LayoutSettings.MODERN_UI, options.modernUI);
	configurationService.setUserConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, options.editorTabStyle ?? ModernUIEditorTabStyle.Connected);

	const instantiationService = workbenchInstantiationService({
		configurationService: () => configurationService,
	}, disposableStore);

	// Feed the fixture's themes to the shared theme service so tab-bar theme lookups resolve.
	const themeService = instantiationService.get(IThemeService) as TestThemeService;
	themeService.setTheme(theme);
	themeService.setFileIconTheme(fileIconTheme);

	// Services the base workbench harness does not stub but the tab bar needs.
	instantiationService.stub(ITreeViewsDnDService, new TreeViewsDnDService());
	instantiationService.stub(INotebookDocumentService, new NotebookDocumentWorkbenchService());

	const contextKeyService = disposableStore.add(instantiationService.createInstance(ContextKeyService));
	instantiationService.stub(IContextKeyService, contextKeyService);

	if (options.headerMenuIds) {
		instantiationService.stub(IMenuService, disposableStore.add(instantiationService.createInstance(MenuService)));
	}

	if (options.breadcrumbs) {
		instantiationService.stub(IBreadcrumbsService, new BreadcrumbsService());
		instantiationService.stub(IOutlineService, new class extends mock<IOutlineService>() { }());
		instantiationService.stub(IWorkspaceContextService, new TestContextService(testWorkspace(file('/project'))));
	}

	// Real decorations service + provider so resource labels get deterministic badges/colors
	// (the `decorations` setting then has something to toggle).
	const decorationsService = disposableStore.add(instantiationService.createInstance(DecorationsService));
	instantiationService.stub(IDecorationsService, decorationsService);
	registerFixtureDecorations(decorationsService, disposableStore);

	// Real editor group model populated with the fixture editors.
	const model = disposableStore.add(instantiationService.createInstance(EditorGroupModel, undefined));
	populateModel(model, options.editors ?? defaultEditorSpecs(), disposableStore);

	const createEditorActions = (disposables: DisposableStore, menuId: MenuId) => {
		const fixtureMenuId = menuId === MenuId.EditorTitleLayout ? options.layoutActionsMenu : menuId !== MenuId.EditorTitle ? menuId : undefined;
		if (fixtureMenuId) {
			const menu = disposables.add(instantiationService.get(IMenuService).createMenu(fixtureMenuId, contextKeyService));
			return { actions: getActionBarActions(menu.getActions({ shouldForwardArgs: true }), 'navigation'), onDidChange: menu.onDidChange };
		}
		return { actions: createFixtureEditorTitleActions(disposables, menuId), onDidChange: Event.None };
	};

	// Lightweight stand-ins for the production `EditorGroupView` / `EditorPart` views.
	const groupView = new class extends mock<IEditorGroupView>() {
		relayoutFn: () => void = () => { };
		override get id() { return model.id; }
		override get count() { return model.count; }
		override get stickyCount() { return model.stickyCount; }
		override get activeEditor() { return model.activeEditor; }
		override get activeEditorPane() { return undefined; }
		override get selectedEditors() { return model.selectedEditors; }
		override get ariaLabel() { return 'Editor Group 1'; }
		override get groupsView(): IEditorGroupsView { return groupsView; }
		override getEditorByIndex(index: number) { return model.getEditorByIndex(index); }
		override getIndexOfEditor(editor: EditorInput) { return model.indexOf(editor); }
		override getEditors(order: EditorsOrder, opts?: { excludeSticky?: boolean }) { return model.getEditors(order, opts); }
		override isActive(editor: EditorInput) { return model.isActive(editor); }
		override isPinned(editorOrIndex: EditorInput | number) { return model.isPinned(editorOrIndex); }
		override isSticky(editorOrIndex: EditorInput | number) { return model.isSticky(editorOrIndex); }
		override isSelected(editorOrIndex: EditorInput | number) { return model.isSelected(editorOrIndex); }
		override createEditorActions(disposables: DisposableStore, menuId = MenuId.EditorTitle) { return createEditorActions(disposables, menuId); }
		override relayout() { this.relayoutFn(); }
		override readonly onDidActiveEditorChange = Event.None;
	};

	// Separate reference returned as the active group when this group is inactive, so that
	// `groupsView.activeGroup === groupView` is false and inactive-group behavior is exercised.
	const otherActiveGroup = new class extends mock<IEditorGroupView>() {
		override focus() { }
	};

	const groupsView = new class extends mock<IEditorGroupsView>() {
		override get partOptions() { return partOptions; }
		override get activeGroup(): IEditorGroupView { return isGroupActive ? groupView : otherActiveGroup; }
		override get groups(): IEditorGroupView[] { return [groupView]; }
		override readonly onDidChangeEditorPartOptions = Event.None;
		override readonly onDidVisibilityChange = Event.None;
	};

	const editorPartsView = new class extends mock<IEditorPartsView>() {
		override get count() { return 1; }
		override getGroup() { return groupView; }
	};

	// Recreate the ancestor chain the tab-bar CSS is scoped to; the fixture container already
	// carries `.monaco-workbench` + theme classes.
	const editorPart = $('.part.editor');
	editorPart.classList.toggle('editor-tabs-multiple', partOptions.showTabs === 'multiple');
	const content = $('.content');
	const groupContainer = $(isGroupActive ? '.editor-group-container.active' : '.editor-group-container');
	const titleContainer = $('.title');
	container.classList.toggle('modern-ui', options.modernUI);
	container.classList.toggle('modern-ui-tabs', options.modernUI);
	container.classList.toggle('modern-ui-connected-editor-tabs', options.modernUI && (options.editorTabStyle ?? ModernUIEditorTabStyle.Connected) === ModernUIEditorTabStyle.Connected);
	titleContainer.classList.toggle('tabs', partOptions.showTabs === 'multiple');
	titleContainer.classList.toggle('show-file-icons', partOptions.showIcons);

	const headerBackground = theme.getColor(partOptions.showTabs === 'multiple' ? EDITOR_GROUP_HEADER_TABS_BACKGROUND : EDITOR_GROUP_HEADER_NO_TABS_BACKGROUND);
	if (headerBackground) {
		titleContainer.style.backgroundColor = `var(--modern-ui-editor-title-background, ${headerBackground})`;
	}

	const editorContainer = $('.editor-container');
	editorContainer.style.height = '96px';
	editorContainer.style.backgroundColor = 'var(--vscode-editor-background)';

	editorPart.appendChild(content);
	content.appendChild(groupContainer);
	groupContainer.appendChild(titleContainer);
	groupContainer.appendChild(editorContainer);
	const grid = $('.monaco-grid-view');
	if (options.modernUI) {
		container.style.backgroundColor = 'transparent';
		grid.style.backgroundColor = 'transparent';
	}
	grid.appendChild(editorPart);
	container.appendChild(grid);

	container.style.width = `${width}px`;
	groupContainer.style.width = '100%';
	const layoutWidth = groupContainer.clientWidth;

	if (options.editorContents !== undefined && model.activeEditor instanceof FixtureEditorInput) {
		editorContainer.style.height = '240px';
		const editorServices = createEditorServices(disposableStore, { colorTheme: theme });
		const textModel = disposableStore.add(createTextModel(editorServices, options.editorContents, model.activeEditor.resource, 'typescript'));
		const editor = disposableStore.add(editorServices.createInstance(CodeEditorWidget, editorContainer, {
			readOnly: true,
			minimap: { enabled: false },
			scrollBeyondLastLine: false,
			lineNumbers: 'on',
			folding: false,
			renderLineHighlight: 'none',
			padding: { top: 16 },
		}, { contributions: [] }));
		editor.setModel(textModel);
		editor.layout(new Dimension(layoutWidth, 240));
	}

	const titleControl = disposableStore.add(instantiationService.createInstance(
		EditorTitleControl,
		titleContainer,
		editorPartsView,
		groupsView,
		groupView,
		model,
		options.headerMenuIds,
		options.showHeader ?? false,
		options.reserveHeaderSpace ? () => true : undefined,
		options.useModernUITabs ?? false,
		undefined,
	));

	const layout = () => {
		titleControl.layout({
			container: new Dimension(layoutWidth, titleControl.getHeight().total),
			available: new Dimension(layoutWidth, 200),
		}, options.headerWidth);
	};
	groupView.relayoutFn = layout;

	titleControl.openEditors(model.getEditors(EditorsOrder.SEQUENTIAL));
	titleControl.setActive(isGroupActive);
	layout();
	if (options.activeTabClipping) {
		disposableStore.add(scheduleAtNextAnimationFrame(getWindow(container), () => {
			const tabsContainer = titleContainer.querySelector<HTMLElement>('.tabs-container');
			const activeTab = tabsContainer?.querySelector<HTMLElement>('.tab.active');
			if (!tabsContainer || !activeTab) {
				throw new Error('The clipped tab fixture requires an active tab');
			}
			tabsContainer.classList.add('scroll');
			switch (options.activeTabClipping) {
				case 'left':
					tabsContainer.scrollLeft = activeTab.offsetLeft + activeTab.offsetWidth / 2;
					break;
				case 'right':
					tabsContainer.scrollLeft = activeTab.offsetLeft + activeTab.offsetWidth / 2 - tabsContainer.clientWidth;
					break;
				case 'left-shoulder':
					tabsContainer.scrollLeft = activeTab.offsetLeft - 4;
					break;
				case 'right-shoulder':
					tabsContainer.scrollLeft = activeTab.offsetLeft + activeTab.offsetWidth - tabsContainer.clientWidth;
					break;
			}
			tabsContainer.dispatchEvent(new UIEvent('scroll'));
		}));
	}
}

function render(modernUI: boolean, options: Omit<IEditorTabsFixtureOptions, 'modernUI'>): (ctx: ComponentFixtureContext) => void {
	return ctx => renderEditorTabsFixture(ctx, { ...options, modernUI });
}

function renderContrastingConnectedOutline(direction: 'ltr' | 'rtl'): (ctx: ComponentFixtureContext) => Promise<void> {
	return async ctx => {
		ctx.container.dir = direction;
		ctx.container.style.setProperty('--vscode-editor-background', '#282a36');
		ctx.container.style.setProperty('--vscode-editorGroupHeader-connectedTabsBackground', '#44475a');
		ctx.container.style.setProperty('--modern-ui-editor-tab-custom-border', 'rgba(248, 248, 242, .5)');
		renderEditorTabsFixture(ctx, {
			modernUI: true,
			editors: [
				{ resource: file('/project/main.ts'), pinned: true },
				{ resource: file('/project/README.md'), pinned: true, active: true },
				{ resource: file('/project/package.json'), pinned: true },
			],
		});
		await waitForFixtureCondition(() => {
			const path = ctx.container.querySelector('.connected-tab-outline path');
			return !!path?.getAttribute('d') && path.getAttribute('stroke') === 'rgba(248, 248, 242, .5)';
		}, 'Expected the contrasting translucent connected outline to render');
	};
}

function renderTabStyleDensityComparison(tabHeight: IEditorPartOptions['tabHeight'], showScrollbar = false): (ctx: ComponentFixtureContext) => void {
	return ctx => {
		for (const [name, modernUI, editorTabStyle] of [
			['Legacy', false, undefined],
			['Pill', true, ModernUIEditorTabStyle.Pill],
			['Connected', true, ModernUIEditorTabStyle.Connected],
		] as const) {
			const label = $('div');
			label.textContent = name;
			label.style.paddingBlock = '8px';
			const container = $('div');
			container.className = ctx.container.className;
			ctx.container.append(label, container);
			renderEditorTabsFixture({ ...ctx, container }, {
				modernUI,
				editorTabStyle,
				partOptions: { tabHeight, titleScrollbarVisibility: showScrollbar ? 'visible' : 'auto' },
				width: showScrollbar ? 520 : undefined,
				breadcrumbs: showScrollbar ? {} : undefined,
				editors: showScrollbar ? manyEditorSpecs(5) : [
					{ resource: file('/project/alpha.ts'), pinned: true },
					{ resource: file('/project/beta.ts'), pinned: true, active: true },
					{ resource: file('/project/gamma.ts'), pinned: true },
				],
			});
		}
	};
}

function renderDensityLayout(layout: 'singleRow' | 'wrapped' | 'wrappedBottomActive', tabHeight: IEditorPartOptions['tabHeight']): (ctx: ComponentFixtureContext) => Promise<void> | void {
	const wrapped = layout === 'wrapped' || layout === 'wrappedBottomActive';
	const bottomActive = layout === 'wrappedBottomActive';
	const renderFixture = render(true, {
		partOptions: { wrapTabs: wrapped, tabHeight, ...(bottomActive ? { editorActionsLocation: 'hidden' } : {}) },
		editors: bottomActive ? manyEditorSpecs(8).slice(0, 10) : wrapped ? manyEditorSpecs() : undefined,
		width: bottomActive ? 820 : wrapped ? 520 : undefined,
	});
	if (!wrapped) {
		return renderFixture;
	}
	return async ctx => {
		renderFixture(ctx);
		let previousLayout: string | undefined;
		for (let attempt = 0; attempt < 10; attempt++) {
			await new Promise<void>(resolve => ctx.disposableStore.add(scheduleAtNextAnimationFrame(getWindow(ctx.container), () => resolve())));
			const strips = Array.from(ctx.container.querySelectorAll<HTMLElement>('.tabs-and-actions-container'));
			const tabs = Array.from(ctx.container.querySelectorAll<HTMLElement>('.tabs-container > .tab'));
			if (!strips.length || !tabs.length) {
				throw new Error('Wrapped tab fixture did not render its tab strip');
			}
			const layout = JSON.stringify({
				heights: strips.map(strip => strip.offsetHeight),
				tabs: tabs.map(tab => [tab.offsetLeft, tab.offsetTop, tab.offsetWidth, tab.offsetHeight]),
			});
			if (layout === previousLayout) {
				if (strips.filter(strip => strip.classList.contains('wrapping')).some(strip => {
					const rowTabs = Array.from(strip.querySelectorAll<HTMLElement>('.tabs-container > .tab'));
					return rowTabs.some((tab, index) => tab.classList.contains('last-in-row') !== (index === rowTabs.length - 1 || tab.offsetTop !== rowTabs[index + 1].offsetTop));
				})) {
					throw new Error('Wrapped tab row markers do not match the rendered rows');
				}
				if (bottomActive && tabs.some(tab => tab.classList.contains('active') && (tab.offsetTop !== Math.max(...tabs.map(tab => tab.offsetTop)) || tab.classList.contains('connected-tab-upper-row')))) {
					throw new Error('The active tab must be connected to the bottom wrapped row');
				}
				return;
			}
			previousLayout = layout;
		}
		throw new Error('Wrapped tab fixture did not reach a stable layout');
	};
}

function createDensityFixtures() {
	return {
		Compact: defineThemedFixtureGroup({
			AcrossTabStyles: defineComponentFixture({
				render: renderTabStyleDensityComparison('compact'),
				expectedVisualDescriptions: ['Legacy, pill, and connected tabs use the same compact tab-height setting, preserving each style and accessible action target.'],
			}),
			SingleRow: defineComponentFixture({
				render: renderDensityLayout('singleRow', 'compact'),
				expectedVisualDescriptions: ['Compact-density tabs preserve the same structure with shorter hitboxes and centered actions.'],
			}),
			SingleTab: defineComponentFixture({
				render: render(true, {
					editors: [{ resource: file('/project/README.md'), pinned: true, active: true }],
					partOptions: { editorActionsLocation: 'hidden', tabHeight: 'compact' },
				}),
				expectedVisualDescriptions: ['A compact single editor retains balanced label spacing without crowding either connected shoulder.'],
			}),
			WrappedBottomActive: defineComponentFixture({
				render: renderDensityLayout('wrappedBottomActive', 'compact'),
				expectedVisualDescriptions: ['Compact bottom-row tabs preserve the same continuous shoulder stroke as default density; upper rows remain separate pills.'],
			}),
			WrappedUpperActive: defineComponentFixture({
				render: renderDensityLayout('wrapped', 'compact'),
				expectedVisualDescriptions: ['Compact-density tabs wrap into equal-height rows while labels and actions remain vertically centered.'],
			}),
		}),
		Default: defineThemedFixtureGroup({
			AcrossTabStyles: defineComponentFixture({
				render: renderTabStyleDensityComparison('default'),
				expectedVisualDescriptions: ['Legacy, pill, and connected tabs use the same default tab-height setting. Painted heights may differ by style; labels and actions remain centered.'],
			}),
			SingleRow: defineComponentFixture({
				render: renderDensityLayout('singleRow', 'default'),
				expectedVisualDescriptions: ['Default-density tabs preserve their standard hitbox height and centered actions.'],
			}),
			SingleTab: defineComponentFixture({
				render: render(true, {
					editors: [{ resource: file('/project/README.md'), pinned: true, active: true }],
					partOptions: { editorActionsLocation: 'hidden' },
				}),
				expectedVisualDescriptions: ['A single editor retains balanced label and Close action spacing without crowding either connected shoulder.'],
			}),
			WrappedBottomActive: defineComponentFixture({
				render: renderDensityLayout('wrappedBottomActive', 'default'),
				expectedVisualDescriptions: ['The active bottom-row tab joins the body separator with a continuous curved stroke on both sides, without changing the height of any row.'],
			}),
			WrappedUpperActive: defineComponentFixture({
				render: renderDensityLayout('wrapped', 'default'),
				expectedVisualDescriptions: ['Default-density tabs wrap into equal-height rows. Upper connected rows remain separate pills and the bottom selected tab joins the editor.'],
			}),
		}),
	};
}

function createLayoutFixtures() {
	const narrowFixedEditors = ['a.ts', 'b.ts', 'c.ts'].map((name, index) => ({
		resource: file(`/project/${name}`), pinned: true, active: index === 1,
	}));
	return {
		ActionsHidden: defineComponentFixture({
			render: render(true, { partOptions: { tabActionCloseVisibility: false } }),
			expectedVisualDescriptions: ['Hiding Close actions removes their reserved controls without changing tab height or modified indicators.'],
		}),
		ActionsOnLeft: defineComponentFixture({
			render: render(true, { partOptions: { tabActionLocation: 'left' } }),
			expectedVisualDescriptions: ['Leading tab actions mirror the default trailing-action spacing without changing label alignment.'],
		}),
		ActionsUnreserved: defineComponentFixture({
			render: render(true, {
				editors: [
					{ resource: file('/project/main.ts'), pinned: true },
					{ resource: file('/project/README.md'), pinned: true, active: true },
					{ resource: file('/project/package.json'), pinned: true },
				],
				partOptions: { tabActionReserveSpace: false },
			}),
			expectedVisualDescriptions: ['Without reserved action space, the active clean tab keeps its Close action visible while inactive clean tabs hide theirs until hover or focus.'],
		}),
		FileIconsMinimal: defineComponentFixture({
			fileIconTheme: 'vs-minimal',
			render: render(true, {}),
		}),
		FileIconsModernWelcome: defineComponentFixture({
			fileIconTheme: 'vscode-modern-icons',
			render: render(true, {
				editors: [{
					resource: URI.from({ scheme: Schemas.walkThrough, authority: 'vscode_getting_started_page' }),
					name: 'Welcome',
					pinned: true,
					active: true,
				}],
				width: 320,
			}),
			expectedVisualDescriptions: ['The Welcome tab displays one full-color product icon without a generic file mask or overlapping artwork.'],
		}),
		FileIconsNone: defineComponentFixture({
			fileIconTheme: 'none',
			render: render(true, {}),
			expectedVisualDescriptions: ['Tabs without a file icon theme use the same balanced iconless leading spacing as the Show Icons disabled setting.'],
		}),
		LongNamesFit: defineComponentFixture({
			render: render(true, { partOptions: { tabSizing: 'fit' }, editors: longLabelEditorSpecs(), width: 520 }),
			expectedVisualDescriptions: ['Fit-sized long labels use their natural widths and scroll rather than overlap actions.'],
		}),
		LongNamesFixed: defineComponentFixture({
			render: render(true, { partOptions: { tabSizing: 'fixed', tabSizingFixedMinWidth: 120, tabSizingFixedMaxWidth: 120 }, editors: longLabelEditorSpecs(), width: 520 }),
			expectedVisualDescriptions: ['Fixed-size long labels use equal tab widths, real ellipses, and stable action columns.'],
		}),
		FixedWidthMaximum: defineComponentFixture({
			fileIconTheme: 'none',
			themes: ['dark'],
			additionalThemes: ['light2026', 'darkHighContrast'],
			render: render(true, {
				editors: narrowFixedEditors,
				partOptions: { tabSizing: 'fixed', tabSizingFixedMinWidth: 50, tabSizingFixedMaxWidth: 60, editorActionsLocation: 'hidden' },
				width: 420,
			}),
			expectedVisualDescriptions: ['Fixed Connected tabs honor a maximum below 80px while keeping the active Close action inside its tab.'],
		}),
		FixedWidthMinimum: defineComponentFixture({
			fileIconTheme: 'none',
			themes: ['dark'],
			additionalThemes: ['light2026', 'darkHighContrast'],
			render: render(true, {
				editors: narrowFixedEditors,
				partOptions: { tabSizing: 'fixed', tabSizingFixedMinWidth: 50, tabSizingFixedMaxWidth: 160, editorActionsLocation: 'hidden' },
				width: 150,
			}),
			expectedVisualDescriptions: ['Fixed Connected tabs shrink to the configured minimum before overflowing a narrow editor group.'],
		}),
		LongNamesShrink: defineComponentFixture({
			render: render(true, { partOptions: { tabSizing: 'shrink' }, editors: longLabelEditorSpecs(), width: 520 }),
			expectedVisualDescriptions: ['Shrink-sized long labels ellipsize while preserving extensions and action targets.'],
		}),
		ChatPartLongTitles: defineComponentFixture({
			render: render(true, { partOptions: CHAT_PART_OPTIONS, editors: longChatTitleEditorSpecs(), width: 640 }),
			expectedVisualDescriptions: ['The tabs of a chat window\'s chat part are equally wide, at most as wide as fixed-size editor tabs by default, keep each chat\'s status icon, and ellipsize long chat titles before the Close action.'],
		}),
		ModifiedAndMultiSelected: defineComponentFixture({
			render: render(true, { editors: multiSelectEditorSpecs() }),
			expectedVisualDescriptions: ['Modified and multi-selected tabs retain their indicators, selected boundaries, and active document connection.'],
		}),
		PinnedIconOnly: defineComponentFixture({
			render: render(true, { partOptions: { pinnedTabSizing: 'compact' }, editors: stickyEditorSpecs() }),
			expectedVisualDescriptions: ['Compact pinned tabs remain distinct from the normal active tab and preserve their icon-only hit targets.'],
		}),
		PinnedSeparateRow: defineComponentFixture({
			render: renderPinnedSeparateRow(),
			expectedVisualDescriptions: ['Pinned tabs appear in a separate row above ordinary tabs with balanced labels and actions.'],
		}),
		ShowBreadCrumbs: defineComponentFixture({
			render: render(true, {
				partOptions: { titleScrollbarVisibility: 'visible' },
				breadcrumbs: {},
				editors: manyEditorSpecs(5),
				width: 360,
			}),
			expectedVisualDescriptions: ['The horizontal tab scrollbar, connected strip separator, and breadcrumb border remain distinct and aligned while the active tab is revealed within an overflowing strip.'],
		}),
	};
}

// ============================================================================
// New tab (+) button
// ============================================================================

const newTabButtonMenu = MenuId.for('fixture.editorTabs.newTabButton');
const newTabButtonAction = { id: 'fixture.editorTabs.newUntitledFile', title: localize2('fixture.editorTabs.newUntitledFile', "New Untitled Text File"), icon: Codicon.newFile };
MenuRegistry.addCommand(newTabButtonAction);
MenuRegistry.appendMenuItem(newTabButtonMenu, { command: newTabButtonAction, group: 'navigation' });

/**
 * Wrapped tabs with the new tab (+) button. Fixed-width tabs fill their rows exactly, so that the button would be alone
 * on the last row; it follows the last tab instead, unless the width does not fit the last tab next to it.
 */
function renderNewTabButtonWrapped(modernUI: boolean, editorTabStyle: ModernUIEditorTabStyle | undefined, width: number, expected: 'followsLastTab' | 'ownRow'): (ctx: ComponentFixtureContext) => Promise<void> {
	return async ctx => {
		renderEditorTabsFixture(ctx, {
			modernUI,
			editorTabStyle,
			width,
			partOptions: { wrapTabs: true, tabSizing: 'fixed', tabSizingFixedMinWidth: 120, tabSizingFixedMaxWidth: 120 },
			headerMenuIds: { tabsBarAddTab: newTabButtonMenu },
			editors: manyEditorSpecs(3).slice(0, 4),
		});
		let previousLayout: string | undefined;
		await waitForFixtureCondition(() => {
			const tabs = Array.from(ctx.container.querySelectorAll<HTMLElement>('.tabs-container > .tab'));
			const add = ctx.container.querySelector<HTMLElement>('.tabs-bar-add-tab');
			const strip = ctx.container.querySelector<HTMLElement>('.tabs-and-actions-container.wrapping');
			if (tabs.length !== 4 || !add || !strip || tabs.some(tab => tab.offsetHeight === 0)) {
				return false;
			}
			const layout = JSON.stringify({ tabs: tabs.map(tab => [tab.offsetLeft, tab.offsetTop, tab.offsetWidth]), add: [add.offsetLeft, add.offsetTop] });
			const stable = layout === previousLayout;
			previousLayout = layout;
			const followsLastTab = tabs.at(-1)!.offsetTop === add.offsetTop;
			return stable && followsLastTab === (expected === 'followsLastTab');
		}, `The new tab button did not reach its expected wrapped layout (${expected})`);
	};
}

function renderPinnedSeparateRow(): (ctx: ComponentFixtureContext) => void {
	const editors = defaultEditorSpecs().slice(0, 3).map((spec, index) => ({
		...spec,
		sticky: index === 0,
		pinned: true,
		dirty: false,
		active: index === 1,
	}));
	return render(true, {
		editors,
		partOptions: {
			editorActionsLocation: 'hidden',
			pinnedTabsOnSeparateRow: true,
			pinnedTabSizing: 'normal',
			tabActionUnpinVisibility: true,
		},
	});
}

export default defineThemedFixtureGroup({ path: 'editor/' }, {
	Density: defineThemedFixtureGroup(createDensityFixtures()),
	Layout: defineThemedFixtureGroup(createLayoutFixtures()),
	NewTabButton: defineThemedFixtureGroup({
		WrappedConnected: defineComponentFixture({
			render: renderNewTabButtonWrapped(true, ModernUIEditorTabStyle.Connected, 300, 'followsLastTab'),
			expectedVisualDescriptions: ['When tabs wrap, the new tab (+) button sits right after the last tab on the last row, never alone on a row of its own.'],
		}),
		WrappedPill: defineComponentFixture({
			render: renderNewTabButtonWrapped(true, ModernUIEditorTabStyle.Pill, 300, 'followsLastTab'),
		}),
		WrappedLegacy: defineComponentFixture({
			render: renderNewTabButtonWrapped(false, undefined, 300, 'followsLastTab'),
		}),
		WrappedTooNarrow: defineComponentFixture({
			render: renderNewTabButtonWrapped(true, ModernUIEditorTabStyle.Connected, 170, 'ownRow'),
			expectedVisualDescriptions: ['When the last tab does not fit next to the new tab (+) button and the editor actions, the button keeps a row of its own without overlapping the actions.'],
		}),
	}),
	ScrollbarPlacement: defineComponentFixture({
		render: renderTabStyleDensityComparison('default', true),
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: [
			'Overflowing Modern UI Pill and Connected tabs show the scrollbar at the top, keeping a consistent tab-strip treatment.',
			'Legacy tabs retain their bottom scrollbar; the breadcrumb bar and editor body remain below each tab strip in all styles.',
		],
	}),
	Styles: defineThemedFixtureGroup({
		ConnectedContrastingOutline: defineComponentFixture({
			render: renderContrastingConnectedOutline('ltr'),
			expectedVisualDescriptions: ['A translucent light outline on contrasting dark tab and editor surfaces has one continuous shoulder-to-baseline stroke, without a doubled horizontal junction.'],
		}),
		ConnectedContrastingOutlineRtl: defineComponentFixture({
			render: renderContrastingConnectedOutline('rtl'),
			expectedVisualDescriptions: ['Right-to-left connected tabs retain the same continuous translucent shoulder outline and mirrored labels and actions.'],
		}),
		Connected: defineComponentFixture({
			render: render(true, {}),
			additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
			expectedVisualDescriptions: [
				'Connected tabs use the dedicated connected strip color while the active tab remains joined to the editor surface.',
			],
		}),
		Legacy: defineComponentFixture({
			render: render(false, {}),
			additionalThemes: ['darkHighContrast', 'lightHighContrast'],
			expectedVisualDescriptions: [
				'With Modern UI disabled, the legacy tab strip and inactive tabs retain the theme legacy background instead of adopting the connected-tab strip color.',
			],
		}),
		Pill: defineComponentFixture({
			render: render(true, { editorTabStyle: ModernUIEditorTabStyle.Pill }),
			additionalThemes: ['darkHighContrast', 'lightHighContrast'],
			expectedVisualDescriptions: [
				'Pill tabs retain their transparent modern surface and separate rounded geometry instead of adopting the connected-tab strip color.',
			],
		}),
		PillMultiSelected: defineComponentFixture({
			render: render(true, { editorTabStyle: ModernUIEditorTabStyle.Pill, editors: multiSelectEditorSpecs() }),
			additionalThemes: ['darkHighContrast', 'lightHighContrast'],
			expectedVisualDescriptions: ['Multi-selected Pill tabs keep a single outer stroke around their fill, including the action area.'],
		}),
		PillMultiSelectedActionsOnLeft: defineComponentFixture({
			render: render(true, { editorTabStyle: ModernUIEditorTabStyle.Pill, editors: multiSelectEditorSpecs(), partOptions: { tabActionLocation: 'left' } }),
			additionalThemes: ['darkHighContrast', 'lightHighContrast'],
			expectedVisualDescriptions: ['Multi-selected Pill tabs with leading actions keep the same outer stroke ownership as trailing actions.'],
		}),
	}),
});
