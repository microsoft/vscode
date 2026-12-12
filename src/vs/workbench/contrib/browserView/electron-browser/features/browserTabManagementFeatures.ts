/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyMod, KeyCode } from '../../../../../base/common/keyCodes.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IEditorGroup, IEditorGroupsService, GroupsOrder } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorsOrder, EditorResourceAccessor, GroupIdentifier, SideBySideEditor, IEditorCommandsContext } from '../../../../common/editor.js';
import { IQuickInputService, IQuickInputButton, IQuickPickItem, IQuickPickSeparator, QuickInputButtonLocation, IQuickPick } from '../../../../../platform/quickinput/common/quickInput.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { BrowserEditorInput } from '../../common/browserEditorInput.js';
import { logBrowserOpen } from '../../../../../platform/browserView/common/browserViewTelemetry.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { AGENT_HOST_SCHEME } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { BrowserViewCommandId } from '../../../../../platform/browserView/common/browserView.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { BROWSER_FILE_SCHEMES, BrowserRemoteProxyEnabledSettingId, BrowserDimOverlaySettingId, getLocalFileBrowserViewSession, IBrowserViewModel, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { BrowserNewTabPlacementSettingId, BrowserUserAgentSettingId, getDefaultBrowserUserAgent } from '../browserViewWorkbenchService.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions, ConfigurationScope } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { BrowserOsSingleSignOnSettingId } from '../../../../../platform/browserView/common/browserWebSso.js';
import { workbenchConfigurationNodeBase } from '../../../../common/configuration.js';
import { isLocalhostAuthority, isAllInterfacesAuthority } from '../../../../../platform/url/common/trustedDomains.js';
import { IConfigurationService, isConfigured } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ExternalUriOpenerPriority } from '../../../../../editor/common/languages.js';
import { registerBuiltInExternalUriOpener } from '../../../externalUriOpener/common/configuration.js';
import { IExternalOpenerProvider, IExternalUriOpener, IExternalUriOpenerService } from '../../../externalUriOpener/common/externalUriOpenerService.js';
import { ToggleTitleBarConfigAction } from '../../../../browser/parts/titlebar/titlebarActions.js';
import { NewTabButtonEntryAction } from '../../../../browser/parts/editor/newTabButton.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { match } from '../../../../../base/common/glob.js';
import { $, addDisposableListener, EventType } from '../../../../../base/browser/dom.js';
import { BrowserEditor, BrowserEditorContribution, BrowserWidgetLocation, BROWSER_EDITOR_ACTIVE, BrowserActionCategory, BrowserActionGroup, IBrowserEditorWidget, IBrowserUrlSuggestion, IBrowserUrlSuggestionProvider } from '../browserEditor.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { IsSessionsWindowContext, ResourceContextKey, EditorTitleContextEditorIdContext, MultipleEditorsSelectedInGroupContext } from '../../../../common/contextkeys.js';
import { matchesSomeScheme, Schemas } from '../../../../../base/common/network.js';
import { BrowserNavigationFeatures } from './browserNavigationFeatures.js';
import { IEditorOptions, ViewColumn } from '../../../../../platform/editor/common/editor.js';
import { IExternalUriOpenContext } from '../../../../../platform/opener/common/opener.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';

const CONTEXT_BROWSER_EDITOR_OPEN = new RawContextKey<boolean>('browserEditorOpen', false, localize('browser.editorOpen', "Whether any browser editor is currently open"));

interface IBrowserQuickPickItem extends IQuickPickItem {
	groupId: GroupIdentifier;
	editor: BrowserEditorInput;
}

const closeButtonItem: IQuickInputButton = {
	iconClass: ThemeIcon.asClassName(Codicon.close),
	tooltip: localize('browser.closeTab', "Close")
};

const closeAllButtonItem: IQuickInputButton = {
	iconClass: ThemeIcon.asClassName(Codicon.closeAll),
	tooltip: localize('browser.closeAllTabs', "Close All"),
	location: QuickInputButtonLocation.Inline
};


/**
 * Manages a quick pick that lists all open browser tabs grouped by editor group,
 * with close buttons, live updates, and an always-visible "New Integrated Browser Tab" entry.
 */
class BrowserTabQuickPick extends Disposable {

	private readonly _quickPick: IQuickPick<IBrowserQuickPickItem, { useSeparators: true }>;
	private readonly _itemListeners = this._register(new DisposableStore());

	private readonly _openNewTabPick: IBrowserQuickPickItem = {
		groupId: -1,
		editor: undefined!,
		label: localize('browser.openNewTab', "New Integrated Browser Tab"),
		iconClass: ThemeIcon.asClassName(Codicon.add),
		alwaysShow: true,
	};

	constructor(
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IQuickInputService quickInputService: IQuickInputService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IBrowserViewWorkbenchService private readonly _browserViewService: IBrowserViewWorkbenchService,
	) {
		super();

		this._quickPick = this._register(quickInputService.createQuickPick<IBrowserQuickPickItem>({ useSeparators: true }));
		this._quickPick.placeholder = localize('browser.quickOpenPlaceholder', "Select a browser tab");
		this._quickPick.matchOnDescription = true;
		this._quickPick.sortByLabel = false;
		this._quickPick.buttons = [closeAllButtonItem];

		this._register(this._quickPick.onDidTriggerItemButton(async ({ item }) => {
			item.editor?.dispose(true);
		}));

		this._register(this._quickPick.onDidTriggerButton(async () => {
			for (const editor of this._browserViewService.getContextualBrowserViews().values()) {
				editor.dispose(true);
			}
		}));

		this._register(this._quickPick.onDidAccept(async () => {
			const [selected] = this._quickPick.selectedItems;
			if (!selected) {
				return;
			}
			if (selected === this._openNewTabPick) {
				logBrowserOpen(telemetryService, 'quickOpenWithoutUrl');
				this._quickPick.hide();
				const editorPane = await this._editorService.openEditor({
					resource: BrowserViewUri.forId(generateUuid()),
				}, await this._browserViewService.getPreferredGroup());
				if (editorPane instanceof BrowserEditor) {
					editorPane.getContribution(BrowserNavigationFeatures)?.openUrlPicker();
				}
			} else {
				await this._editorService.openEditor(selected.editor, await this._browserViewService.getPreferredGroup(selected.groupId));
			}
		}));

		this._register(this._quickPick.onDidHide(() => this.dispose()));
	}

	show(): void {
		this._buildItems();

		// Pre-select the currently active browser editor
		const activeEditor = this._editorService.activeEditor;
		if (activeEditor instanceof BrowserEditorInput) {
			const activePick = (this._quickPick.items as readonly (IBrowserQuickPickItem | IQuickPickSeparator)[])
				.find((item): item is IBrowserQuickPickItem => item.type !== 'separator' && item.editor === activeEditor);
			if (activePick) {
				this._quickPick.activeItems = [activePick];
			}
		}

		this._quickPick.show();
	}

	private _buildItems(): void {
		this._itemListeners.clear();

		// Remember which editor was active so we can restore selection
		const activeEditor = this._quickPick.activeItems[0]?.editor;

		const picks: (IBrowserQuickPickItem | IQuickPickSeparator)[] = [];
		const groups = this._editorGroupsService.getGroups(GroupsOrder.GRID_APPEARANCE);

		const groupsWithBrowserEditors = groups
			.map(group => ({ group, browserEditors: group.editors.filter((e): e is BrowserEditorInput => e instanceof BrowserEditorInput) }))
			.filter(({ browserEditors }) => browserEditors.length > 0);

		// Track which view IDs appear in at least one editor group
		const viewsInGroups = new Set<string>();
		for (const { browserEditors } of groupsWithBrowserEditors) {
			for (const editor of browserEditors) {
				viewsInGroups.add(editor.id);
			}
		}

		// Background views: known but not open in any editor group
		const backgroundEditors = [...this._browserViewService.getContextualBrowserViews().values()].filter(e => !viewsInGroups.has(e.id));
		const backgroundLabel = localize('browser.backgroundGroup', "Background");

		// Build sections: each editor group + optional background
		type Section = { label: string; ariaLabel: string; groupId: number; editors: BrowserEditorInput[]; isPinned?: (e: BrowserEditorInput) => boolean };
		const sections: Section[] = groupsWithBrowserEditors.map(({ group, browserEditors }) => ({
			label: group.label,
			ariaLabel: group.ariaLabel,
			groupId: group.id,
			editors: browserEditors,
			isPinned: e => group.isPinned(e),
		}));
		if (backgroundEditors.length > 0) {
			sections.push({ label: backgroundLabel, ariaLabel: backgroundLabel, groupId: ACTIVE_GROUP, editors: backgroundEditors });
		}
		for (const { group } of groupsWithBrowserEditors) {
			this._itemListeners.add(group.onDidModelChange(() => this._buildItems()));
		}
		this._itemListeners.add(this._browserViewService.onDidChangeBrowserViews(() => this._buildItems()));

		const hasMultipleSections = sections.length > 1;
		let newActivePick: IBrowserQuickPickItem | undefined;

		for (const section of sections) {
			if (hasMultipleSections) {
				picks.push({ type: 'separator', label: section.label });
			}
			for (const editor of section.editors) {
				const icon = editor.getIcon();
				const description = editor.getDescription();
				const nameAndDescription = description ? `${editor.getName()} ${description}` : editor.getName();
				const pick: IBrowserQuickPickItem = {
					groupId: section.groupId,
					editor,
					label: editor.getName(),
					ariaLabel: hasMultipleSections
						? localize('browserEntryAriaLabelWithGroup', "{0}, {1}", nameAndDescription, section.ariaLabel)
						: nameAndDescription,
					description,
					buttons: [closeButtonItem],
					italic: section.isPinned ? !section.isPinned(editor) : undefined,
				};
				if (icon instanceof URI) {
					pick.iconPath = { dark: icon };
				} else if (icon) {
					pick.iconClass = ThemeIcon.asClassName(icon);
				}
				picks.push(pick);

				if (editor === activeEditor) {
					newActivePick = pick;
				}

				this._itemListeners.add(editor.onDidChangeLabel(() => this._buildItems()));
			}
		}

		picks.push({ type: 'separator' });
		picks.push(this._openNewTabPick);

		this._quickPick.keepScrollPosition = true;
		this._quickPick.items = picks;
		if (newActivePick) {
			this._quickPick.activeItems = [newActivePick];
		}
	}
}

class QuickOpenBrowserAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.QuickOpen,
			title: localize2('browser.quickOpenAction', "Quick Open Browser Tab..."),
			icon: Codicon.globe,
			category: BrowserActionCategory,
			f1: true,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				// Note: on Linux this conflicts with the "toggle block comment" keybinding.
				//       it's not as problem at the moment becase oh the `when`, but worth noting for the future.
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyA,
				when: BROWSER_EDITOR_ACTIVE
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		const picker = accessor.get(IInstantiationService).createInstance(BrowserTabQuickPick);
		picker.show();
	}
}

interface IOpenBrowserOptions {
	url?: string;
	openToSide?: boolean;

	/**
	 * If set, the first existing tab with a URL matching this glob pattern will be reused / focused instead of opening a new tab.
	 *
	 * This is used by Live Preview extension to reuse tabs, especially after reload / restart.
	 */
	reuseUrlFilter?: string;
}

class OpenIntegratedBrowserAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.Open,
			title: localize2('browser.openAction', "Open Integrated Browser"),
			category: BrowserActionCategory,
			icon: Codicon.globe,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor, urlOrOptions?: string | IOpenBrowserOptions): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const telemetryService = accessor.get(ITelemetryService);
		const browserViewService = accessor.get(IBrowserViewWorkbenchService);

		// Parse arguments
		const options = typeof urlOrOptions === 'string' ? { url: urlOrOptions } : (urlOrOptions ?? {});
		const resource = BrowserViewUri.forId(generateUuid());
		const group = await browserViewService.getPreferredGroup(options.openToSide ? SIDE_GROUP : undefined);

		if (options.reuseUrlFilter) {
			const filterUri = URI.parse(options.reuseUrlFilter);
			const matchingEditor = [...browserViewService.getContextualBrowserViews().values()].find((e) => {
				const editorUri = URI.parse(e.url || '');
				// URIs default to putting "file" scheme. Check that the scheme is really in the filter.
				if (filterUri.scheme && options.reuseUrlFilter!.startsWith(`${filterUri.scheme}:`) && filterUri.scheme !== editorUri.scheme) {
					return false;
				}
				if (filterUri.authority && !match(filterUri.authority, editorUri.authority)) {
					return false;
				}
				if (filterUri.path && !match(filterUri.path, editorUri.path)) {
					return false;
				}
				if (filterUri.query) {
					const filterParams = new URLSearchParams(filterUri.query);
					const editorParams = new URLSearchParams(editorUri.query);
					if (![...filterParams].every(([key, value]) => match(value, editorParams.get(key) ?? ''))) {
						return false;
					}
				}

				return true;
			});
			if (matchingEditor) {
				if (options.url) {
					matchingEditor.navigate(options.url);
				}
				// Reveal the existing browser tab where it already lives rather than
				// relocating it into the docked group (which would move a tab out of a
				// modal group when `workbench.editor.useModal: 'all'`).
				await editorService.openEditor(matchingEditor);
				return;
			}
		}

		logBrowserOpen(telemetryService, options.url ? 'commandWithUrl' : 'commandWithoutUrl');

		const editorPane = await editorService.openEditor({ resource, options: { viewState: { url: options.url } } }, group);

		// Lock the group when opening to the side
		if (options.openToSide && editorPane?.group) {
			editorPane.group.lock(true);
		}
		if (!options.url && editorPane instanceof BrowserEditor) {
			editorPane.getContribution(BrowserNavigationFeatures)?.openUrlPicker();
		}
	}
}

class OpenFileInIntegratedBrowserAction extends Action2 {
	constructor() {
		const IS_SUPPORTED_BROWSER_FILE = ContextKeyExpr.and(
			// Remote files can only be loaded by tabs on a remote network, which needs the remote proxy.
			ContextKeyExpr.or(
				ResourceContextKey.Scheme.isEqualTo(Schemas.file),
				ContextKeyExpr.and(
					ContextKeyExpr.has(`config.${BrowserRemoteProxyEnabledSettingId}`),
					// Only the Agents window has a network resolver for agent hosts.
					ContextKeyExpr.or(
						ResourceContextKey.Scheme.isEqualTo(Schemas.vscodeRemote),
						ContextKeyExpr.and(ResourceContextKey.Scheme.isEqualTo(AGENT_HOST_SCHEME), IsSessionsWindowContext),
					),
				),
			),
			ContextKeyExpr.regex(ResourceContextKey.Extension.key, /\.(?:html?|mht(?:ml)?)$/i),
		);
		super({
			id: BrowserViewCommandId.OpenFile,
			title: localize2('browser.openFileAction', "Open in Integrated Browser"),
			category: BrowserActionCategory,
			icon: Codicon.globe,
			f1: true,
			precondition: IS_SUPPORTED_BROWSER_FILE,
			menu: [
				{
					id: MenuId.ExplorerContext,
					group: 'navigation',
					order: 29,
					when: IS_SUPPORTED_BROWSER_FILE,
				},
				{
					id: MenuId.EditorTitleContext,
					group: '1_open',
					order: 5,
					when: IS_SUPPORTED_BROWSER_FILE,
				},
				{
					id: MenuId.EditorTitle,
					group: 'navigation',
					order: 99,
					when: IS_SUPPORTED_BROWSER_FILE,
				},
			]
		});
	}

	async run(accessor: ServicesAccessor, resource?: URI): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const telemetryService = accessor.get(ITelemetryService);
		const browserViewService = accessor.get(IBrowserViewWorkbenchService);

		// Resolve the file URI from the context or the active editor
		const fileUri = resource ?? EditorResourceAccessor.getOriginalUri(editorService.activeEditor, { filterByScheme: [...BROWSER_FILE_SCHEMES], supportSideBySide: SideBySideEditor.PRIMARY });
		if (!fileUri) {
			return;
		}

		logBrowserOpen(telemetryService, 'openFileCommand');

		const browserUri = BrowserViewUri.forId(generateUuid());
		const session = getLocalFileBrowserViewSession(fileUri, browserViewService.resolveNetwork({ type: 'user' }));
		await editorService.openEditor({ resource: browserUri, options: { viewState: { url: fileUri.toString(), session } } }, await browserViewService.getPreferredGroup());
	}
}

class NewTabAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.NewTab,
			title: localize2('browser.newTabAction', "New Tab"),
			category: BrowserActionCategory,
			icon: Codicon.add,
			f1: true,
			precondition: BROWSER_EDITOR_ACTIVE,
			menu: {
				id: MenuId.BrowserActionsToolbar,
				group: BrowserActionGroup.Tabs,
				order: 1,
				isHiddenByDefault: true,
			},
			// When already in a browser, Ctrl/Cmd + T opens a new tab
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib + 50, // Priority over search actions
				primary: KeyMod.CtrlCmd | KeyCode.KeyT,
			}
		});
	}

	async run(accessor: ServicesAccessor, _browserEditor = accessor.get(IEditorService).activeEditorPane): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const telemetryService = accessor.get(ITelemetryService);
		const browserViewService = accessor.get(IBrowserViewWorkbenchService);
		const resource = BrowserViewUri.forId(generateUuid());

		logBrowserOpen(telemetryService, 'newTabCommand');

		const editorPane = await editorService.openEditor({ resource }, await browserViewService.getPreferredGroup());
		if (editorPane instanceof BrowserEditor) {
			editorPane.getContribution(BrowserNavigationFeatures)?.openUrlPicker();
		}
	}
}

class DuplicateTabAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.DuplicateTab,
			precondition: MultipleEditorsSelectedInGroupContext.negate(),
			title: localize2('browser.duplicateTab', "Duplicate Tab"),
			category: BrowserActionCategory,
			menu: {
				id: MenuId.EditorTitleContext,
				group: '1_open',
				order: 20,
				when: EditorTitleContextEditorIdContext.isEqualTo(BrowserEditorInput.EDITOR_ID),
			},
		});
	}

	async run(accessor: ServicesAccessor, _resource?: URI, context?: IEditorCommandsContext): Promise<void> {
		const editorGroupsService = accessor.get(IEditorGroupsService);
		const group = context ? editorGroupsService.getGroup(context.groupId) : editorGroupsService.activeGroup;
		const source = context?.editorIndex !== undefined ? group?.getEditorByIndex(context.editorIndex) : group?.activeEditor;
		if (!group || !(source instanceof BrowserEditorInput)) {
			return;
		}

		const duplicate = source.copy('duplicateTab');
		await accessor.get(IEditorService).openEditor(duplicate, {
			pinned: true,
			index: group.getIndexOfEditor(source) + 1,
		}, group.id);
	}
}

class CloseAllBrowserTabsAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.CloseAll,
			title: localize2('browser.closeAll', "Close All Browser Tabs"),
			category: BrowserActionCategory,
			f1: true,
			precondition: CONTEXT_BROWSER_EDITOR_OPEN,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorGroupsService = accessor.get(IEditorGroupsService);
		for (const group of editorGroupsService.getGroups(GroupsOrder.GRID_APPEARANCE)) {
			const browserEditors = group.getEditors(EditorsOrder.SEQUENTIAL).filter((e): e is BrowserEditorInput => e instanceof BrowserEditorInput);
			if (browserEditors.length > 0) {
				await group.closeEditors(browserEditors);
			}
		}
	}
}

class CloseAllBrowserTabsInGroupAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.CloseAllInGroup,
			title: localize2('browser.closeAllInGroup', "Close All Browser Tabs in Group"),
			category: BrowserActionCategory,
			f1: true,
			precondition: BROWSER_EDITOR_ACTIVE,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorGroupsService = accessor.get(IEditorGroupsService);
		const editorService = accessor.get(IEditorService);
		const group = editorGroupsService.getGroup(editorService.activeEditorPane?.group?.id ?? editorGroupsService.activeGroup.id);
		if (!group) {
			return;
		}
		const browserEditors = group.getEditors(EditorsOrder.SEQUENTIAL).filter((e): e is BrowserEditorInput => e instanceof BrowserEditorInput);
		if (browserEditors.length > 0) {
			await group.closeEditors(browserEditors);
		}
	}
}

class OpenOrListBrowsersAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.OpenOrList,
			title: localize2('browser.openOrListAction', "Browser"),
			icon: Codicon.globe,
			f1: false,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Slash,
			},
			menu: {
				id: MenuId.TitleBar,
				group: 'navigation',
				order: 10,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('config.workbench.browser.showInTitleBar', false).negate(),
					ContextKeyExpr.or(
						CONTEXT_BROWSER_EDITOR_OPEN,
						// This is a hack to work around `true` just testing for truthiness of the key. It works since `1 == true` in JS.
						ContextKeyExpr.equals('config.workbench.browser.showInTitleBar', 1)
					)
				),
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const browserViewService = accessor.get(IBrowserViewWorkbenchService);
		const commandService = accessor.get(ICommandService);

		const hasOpenBrowserEditor = browserViewService.getContextualBrowserViews().size > 0;

		if (hasOpenBrowserEditor) {
			await commandService.executeCommand(BrowserViewCommandId.QuickOpen);
			return;
		}

		await commandService.executeCommand(BrowserViewCommandId.Open);
	}
}

// Register in View menu
MenuRegistry.appendMenuItem(MenuId.MenubarViewMenu, {
	group: '4_auxbar',
	command: {
		id: BrowserViewCommandId.OpenOrList,
		title: localize({ key: 'miOpenBrowser', comment: ['&& denotes a mnemonic'] }, "&&Browser")
	},
	order: 2
});

// Register as "Close All Browser Tabs" action in editor title menu to align with the regular "Close All" action
MenuRegistry.appendMenuItem(MenuId.EditorTitleContext, { command: { id: BrowserViewCommandId.CloseAllInGroup, title: localize('browser.closeAllInGroupShort', "Close All Browser Tabs") }, group: '1_close', order: 55, when: BROWSER_EDITOR_ACTIVE });

// Agents window: surface New Tab as a primary editor title toolbar icon so the
// browser editor title bar isn't left showing only the overflow (...) menu.
MenuRegistry.appendMenuItem(MenuId.EditorTitle, {
	command: {
		id: BrowserViewCommandId.NewTab,
		title: localize2('browser.newTabAction', "New Tab"),
		icon: Codicon.add
	},
	group: 'navigation',
	order: 1,
	when: ContextKeyExpr.and(BROWSER_EDITOR_ACTIVE, IsSessionsWindowContext)
});

registerAction2(QuickOpenBrowserAction);
registerAction2(OpenIntegratedBrowserAction);
registerAction2(class OpenIntegratedBrowserFromNewTabButtonAction extends NewTabButtonEntryAction {
	constructor() {
		super({
			id: BrowserViewCommandId.Open + '.fromNewTabButton',
			title: localize2('browser.openFromNewTabButton', "New Integrated Browser"),
			icon: Codicon.globe,
			order: 4,
		});
	}

	protected override async openTab(accessor: ServicesAccessor, group: IEditorGroup, options: IEditorOptions): Promise<unknown> {
		const editorService = accessor.get(IEditorService);
		logBrowserOpen(accessor.get(ITelemetryService), 'newTabButton');

		const editorPane = await editorService.openEditor({ resource: BrowserViewUri.forId(generateUuid()), options }, group);
		if (editorPane instanceof BrowserEditor) {
			editorPane.getContribution(BrowserNavigationFeatures)?.openUrlPicker();
		}
		return editorPane;
	}
});
registerAction2(OpenFileInIntegratedBrowserAction);
registerAction2(OpenOrListBrowsersAction);
registerAction2(NewTabAction);
registerAction2(DuplicateTabAction);
registerAction2(CloseAllBrowserTabsAction);
registerAction2(CloseAllBrowserTabsInGroupAction);

registerAction2(class ToggleBrowserTitleBarButton extends ToggleTitleBarConfigAction {
	constructor() {
		super('workbench.browser.showInTitleBar', localize('toggle.browser', 'Integrated Browser'), localize('toggle.browserDescription', "Toggle visibility of the Integrated Browser button in title bar"), 8);
	}
});

/**
 * Tracks whether any browser editor is open across all editor groups and
 * keeps the `browserEditorOpen` context key in sync.
 */
class BrowserEditorOpenContextKeyContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.browserEditorOpenContextKey';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IBrowserViewWorkbenchService browserViewService: IBrowserViewWorkbenchService,
	) {
		super();

		const contextKey = CONTEXT_BROWSER_EDITOR_OPEN.bindTo(contextKeyService);
		const update = () => contextKey.set(browserViewService.getContextualBrowserViews().size > 0);

		update();
		this._register(browserViewService.onDidChangeBrowserViews(() => update()));
	}
}

registerWorkbenchContribution2(BrowserEditorOpenContextKeyContribution.ID, BrowserEditorOpenContextKeyContribution, WorkbenchPhase.AfterRestored);

/**
 * Offers the Integrated Browser as an external URI opener for http(s) links. It is preferred for
 * localhost URLs and all-interfaces URLs when the setting is enabled.
 */
export class LocalhostLinkOpenerContribution extends Disposable implements IWorkbenchContribution, IExternalOpenerProvider {
	static readonly ID = 'workbench.contrib.localhostLinkOpener';
	static readonly OPENER_ID = 'workbench.integratedBrowser';

	private readonly _opener: IExternalUriOpener = {
		id: LocalhostLinkOpenerContribution.OPENER_ID,
		label: localize('browser.externalUriOpener', "Open in Integrated Browser"),
		canOpen: async uri => this.opensByDefault(uri) ? ExternalUriOpenerPriority.Preferred : ExternalUriOpenerPriority.Option,
		openExternalUri: (href, ctx) => this.open(href, ctx),
	};

	constructor(
		@IExternalUriOpenerService externalUriOpenerService: IExternalUriOpenerService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
	) {
		super();

		this._register(externalUriOpenerService.registerExternalOpenerProvider(this));
		// The Simple Browser opener delegates to the Integrated Browser, so only this one is offered
		this._register(registerBuiltInExternalUriOpener(LocalhostLinkOpenerContribution.OPENER_ID, localize('browser.externalUriOpener.description', "Open in the Integrated Browser."), ['simpleBrowser.open']));
	}

	async *getOpeners(targetUri: URI): AsyncIterable<IExternalUriOpener> {
		if (matchesSomeScheme(targetUri, Schemas.http, Schemas.https)) {
			yield this._opener;
		}
	}

	private opensByDefault(uri: URI): boolean {
		if (!this.configurationService.getValue<boolean>('workbench.browser.openLocalhostLinks')) {
			return false;
		}

		try {
			const { host } = new URL(uri.toString(true));
			return isLocalhostAuthority(host) || isAllInterfacesAuthority(host);
		} catch {
			return false;
		}
	}

	private async open(href: string, ctx: IExternalUriOpenContext): Promise<boolean> {
		// Remote browsers need the original URL, not the forwarded address or a re-encoded URI.
		if (this.browserViewWorkbenchService.resolveNetwork({ type: 'user' })) {
			href = ctx.sourceHref;
		}

		logBrowserOpen(this.telemetryService, 'localhostLinkOpener');

		// Check whether the setting was explicitly set by the user or is still at its default value.
		// When it is a default, tag the viewState so that the hint pill can be shown.
		const isDefaultLinkOpen = this.opensByDefault(ctx.sourceUri) && !isConfigured(this.configurationService.inspect('workbench.browser.openLocalhostLinks'));

		const browserUri = BrowserViewUri.forId(generateUuid());
		await this.editorService.openEditor({ resource: browserUri, options: { pinned: true, viewState: { url: href, isDefaultLinkOpen } } }, await this.browserViewWorkbenchService.getPreferredGroup(ctx.viewColumn === ViewColumn.Beside ? SIDE_GROUP : undefined, ctx.sourceWindowId));
		return true;
	}
}

registerWorkbenchContribution2(LocalhostLinkOpenerContribution.ID, LocalhostLinkOpenerContribution, WorkbenchPhase.BlockStartup);

// ---- Link opened hint pill (URL bar widget) --------------------------------

const LOCALHOST_HINT_DISMISSED_KEY = 'workbench.browser.linkOpenedHintDismissed';

/**
 * A small pill shown in the URL bar that informs the user their link was opened
 * in the Integrated Browser by default. Clicking it shows a tooltip
 * with an explanation and options to open settings or dismiss permanently.
 */
class LinkOpenedHintPill extends BrowserEditorContribution {

	private readonly _pill: HTMLElement;
	private readonly _attentionTimeout = this._register(new MutableDisposable());

	constructor(
		editor: BrowserEditor,
		@IHoverService private readonly hoverService: IHoverService,
		@IStorageService private readonly storageService: IStorageService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService
	) {
		super(editor);

		this._pill = $('.browser-link-opened-hint-pill');
		this._pill.tabIndex = 0;
		this._pill.role = 'button';
		this._pill.ariaLabel = localize('browser.linkOpenedHint.ariaLabel', "This link opened in the integrated browser");
		this._pill.ariaHidden = 'true';

		const icon = $('span');
		icon.className = ThemeIcon.asClassName(Codicon.info);
		const label = $('span');
		label.textContent = localize('browser.linkOpenedHint.label', "Link opened here");

		this._pill.appendChild(icon);
		this._pill.appendChild(label);

		const hoverOptions = () => ({
			content: new MarkdownString(localize('browser.linkOpenedHint.detail', "**Integrated Browser**\n\nLocalhost links automatically open in the integrated browser.")),
			actions: [
				{
					label: localize('browser.linkOpenedHint.openSettings', "Open Settings"),
					commandId: 'workbench.action.openSettings',
					iconClass: ThemeIcon.asClassName(Codicon.settingsGear),
					run: () => {
						this.preferencesService.openUserSettings({ query: 'workbench.browser.openLocalhostLinks' });
					}
				},
				{
					label: localize('browser.linkOpenedHint.dismiss', "Don't Show Again"),
					commandId: '',
					run: () => {
						this._dismiss();
					}
				}
			],
			position: { hoverPosition: HoverPosition.BELOW }
		});

		this._register(this.hoverService.setupDelayedHover(this._pill, hoverOptions, { setupKeyboardEvents: true }));
		this._register(addDisposableListener(this._pill, EventType.CLICK, () => {
			this.hoverService.showInstantHover({ ...hoverOptions(), target: this._pill, persistence: { sticky: true } }, true);
		}));
	}

	override get widgets(): readonly IBrowserEditorWidget[] {
		return [{ location: BrowserWidgetLocation.PostUrl, element: this._pill, order: 100 }];
	}

	protected override onModelAttached(_model: IBrowserViewModel, _store: DisposableStore, isNew: boolean): void {
		if (IsSessionsWindowContext.getValue(this.contextKeyService)) {
			this._setVisible(false);
			return;
		}

		const input = this.editor.input;
		if (input instanceof BrowserEditorInput && input.isDefaultLinkOpen) {
			const dismissed = this.storageService.getBoolean(LOCALHOST_HINT_DISMISSED_KEY, StorageScope.APPLICATION, false);
			this._setVisible(!dismissed);
			if (!dismissed && isNew) {
				this._callAttention();
			}
		} else {
			this._setVisible(false);
		}
	}

	override onModelDetached(): void {
		this._attentionTimeout.clear();
		this._setVisible(false);
	}

	private _setVisible(visible: boolean): void {
		if (!visible) {
			this._attentionTimeout.clear();
			this._pill.classList.remove('attention');
		}
		this._pill.classList.toggle('visible', visible);
		this._pill.ariaHidden = visible ? 'false' : 'true';
	}

	private _callAttention(): void {
		this._attentionTimeout.clear();
		this._pill.classList.remove('attention');
		// Start collapsed (icon only), expand after 300ms, then collapse back after another 2s
		this._attentionTimeout.value = disposableTimeout(() => {
			this._pill.classList.add('attention');
			this._attentionTimeout.value = disposableTimeout(() => {
				this._pill.classList.remove('attention');
			}, 2000);
		}, 300);
	}

	private _dismiss(): void {
		this.storageService.store(LOCALHOST_HINT_DISMISSED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		this._setVisible(false);
	}
}

BrowserEditor.registerContribution(LinkOpenedHintPill);

/**
 * Contributes URL-bar suggestions for the user's other open browser tabs.
 * Picking one swaps the navbar's editor input for the tab's input (moving
 * the target into our slot, then closing the previously-active input) so
 * picking from the URL bar feels like "replace this tab with that one".
 */
class BrowserTabUrlSuggestions extends BrowserEditorContribution {

	private readonly _onDidChange = this._register(new Emitter<void>());
	private readonly _groupListeners = this._register(new DisposableMap<GroupIdentifier>());
	private readonly _editorLabelListeners = this._register(new DisposableMap<string>());

	private readonly _provider: IBrowserUrlSuggestionProvider;

	constructor(
		editor: BrowserEditor,
		@IBrowserViewWorkbenchService private readonly _browserViewService: IBrowserViewWorkbenchService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
	) {
		super(editor);

		// Re-fire onDidChange whenever the set of tabs, the group structure, or
		// any tab's label changes so the URL picker's open-tabs list stays live
		// (additions/removals) and ordered by current group visibility.
		for (const group of this._editorGroupsService.getGroups(GroupsOrder.GRID_APPEARANCE)) {
			this._trackGroup(group);
		}
		this._register(this._editorGroupsService.onDidAddGroup(group => {
			this._trackGroup(group);
			this._onDidChange.fire();
		}));
		this._register(this._editorGroupsService.onDidRemoveGroup(group => {
			this._groupListeners.deleteAndDispose(group.id);
			this._onDidChange.fire();
		}));
		this._register(this._editorGroupsService.onDidMoveGroup(() => this._onDidChange.fire()));
		this._register(this._editorGroupsService.onDidChangeGroupIndex(() => this._onDidChange.fire()));

		this._refreshEditorLabelListeners();
		this._register(this._browserViewService.onDidChangeBrowserViews(() => {
			this._refreshEditorLabelListeners();
			this._onDidChange.fire();
		}));

		this._provider = {
			label: localize('browser.openTabs', "Open Tabs"),
			description: localize('browser.openTabsDescription', "Select a tab to switch"),
			order: 100,
			actions: [],
			onDidChange: this._onDidChange.event,
			getSuggestions: async ({ input }) => {
				// Only surface tab suggestions on a new / empty tab.
				if (input.url) {
					return [];
				}
				return this._collectSuggestions(input);
			},
		};
	}

	override get urlSuggestionProviders(): readonly IBrowserUrlSuggestionProvider[] {
		return [this._provider];
	}

	private _trackGroup(group: IEditorGroup): void {
		this._groupListeners.set(group.id, group.onDidModelChange(() => this._onDidChange.fire()));
	}

	private _refreshEditorLabelListeners(): void {
		const known = this._browserViewService.getContextualBrowserViews();
		for (const id of [...this._editorLabelListeners.keys()]) {
			if (!known.has(id)) {
				this._editorLabelListeners.deleteAndDispose(id);
			}
		}
		for (const [id, editor] of known) {
			if (!this._editorLabelListeners.has(id)) {
				this._editorLabelListeners.set(id, editor.onDidChangeLabel(() => this._onDidChange.fire()));
			}
		}
	}

	/**
	 * Return tabs in editor-group visibility order (grid appearance, then
	 * within-group editor order), with background tabs (known but not open
	 * in any group) appended at the end. Excludes the editor's own input.
	 */
	private _collectSuggestions(input: BrowserEditorInput): IBrowserUrlSuggestion[] {
		const ordered: BrowserEditorInput[] = [];
		const seen = new Set<string>();
		for (const group of this._editorGroupsService.getGroups(GroupsOrder.GRID_APPEARANCE)) {
			for (const editor of group.editors) {
				if (editor instanceof BrowserEditorInput && !seen.has(editor.id)) {
					seen.add(editor.id);
					ordered.push(editor);
				}
			}
		}
		for (const tab of this._browserViewService.getContextualBrowserViews().values()) {
			if (!seen.has(tab.id)) {
				seen.add(tab.id);
				ordered.push(tab);
			}
		}

		const suggestions: IBrowserUrlSuggestion[] = [];
		for (const tab of ordered) {
			if (tab === input) {
				continue;
			}
			const rawIcon = tab.getIcon();
			suggestions.push({
				id: tab.id,
				label: tab.getName(),
				description: tab.getDescription(),
				icon: rawIcon instanceof URI ? undefined : rawIcon,
				iconPath: rawIcon instanceof URI ? { dark: rawIcon } : undefined,
				apply: source => this._switchToTab(source, tab),
			});
		}
		return suggestions;
	}

	/**
	 * Close {@link source} and focus {@link target} where it already lives.
	 *
	 * The navbar's picker-hide handler synchronously calls
	 * `ensureBrowserFocus()` on the source editor before any of our awaits
	 * resolve, so we have to explicitly refocus the target group after the
	 * editor service operations complete — otherwise focus snaps back to
	 * the (about-to-close) source's window.
	 */
	private async _switchToTab(source: BrowserEditorInput, target: BrowserEditorInput): Promise<void> {
		if (source === target) {
			await this._editorService.openEditor(target);
			return;
		}
		const sourceGroup = this._editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE).find(g => g.contains(source));
		if (sourceGroup) {
			await sourceGroup.closeEditor(source, { preserveFocus: true });
		}
		await this._editorService.openEditor(target);
	}
}

BrowserEditor.registerContribution(BrowserTabUrlSuggestions);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		'workbench.browser.showInTitleBar': {
			type: ['boolean', 'string'],
			enum: [true, false, 'whenOpen'],
			enumDescriptions: [
				localize({ comment: ['This is the description for a setting. Values surrounded by single quotes are not to be translated.'], key: 'browser.showInTitleBar.true' }, 'The button is always shown in the title bar.'),
				localize({ comment: ['This is the description for a setting. Values surrounded by single quotes are not to be translated.'], key: 'browser.showInTitleBar.false' }, 'The button is never shown in the title bar.'),
				localize({ comment: ['This is the description for a setting. Values surrounded by single quotes are not to be translated.'], key: 'browser.showInTitleBar.whenOpen' }, 'The button is shown in the title bar when a browser editor is open.')
			],
			default: 'whenOpen',
			experiment: { mode: 'startup' },
			description: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.showInTitleBar' },
				'Controls whether the Integrated Browser button is shown in the title bar.'
			)
		},
		'workbench.browser.openLocalhostLinks': {
			type: 'boolean',
			default: false,
			experiment: { mode: 'startup' },
			markdownDescription: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.openLocalhostLinks' },
				'When enabled, localhost links (`localhost`, `127.0.0.1`, `[::1]`) and all-interfaces links (`0.0.0.0`, `[0:0:0:0:0:0:0:0]`, `[::]`) from the terminal, chat, and other sources will open in the Integrated Browser instead of the system browser.'
			),
			agentsWindow: { default: true },
		},
		[BrowserUserAgentSettingId]: {
			type: 'string',
			default: getDefaultBrowserUserAgent(),
			markdownDescription: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.userAgent' },
				"The user agent used by the Integrated Browser. Device emulation overrides this value."
			),
			scope: ConfigurationScope.WINDOW,
		},
		[BrowserOsSingleSignOnSettingId]: {
			type: 'boolean',
			default: false,
			included: isWindows || isMacintosh,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			markdownDescription: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.osSingleSignOn.enabled' },
				"When enabled, user-owned Integrated Browser tabs using global or workspace storage sign in to Microsoft Entra sites with the work or school account of the operating system, on Windows and macOS. Does not apply to agent-owned tabs, ephemeral storage, or remote networks. Requires a restart."
			),
		},
		[BrowserDimOverlaySettingId]: {
			type: 'boolean',
			default: true,
			experiment: { mode: 'startup' },
			markdownDescription: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.dimOnOverlay' },
				"Controls whether the Integrated Browser page is dimmed when a temporary element, such as a context menu or tooltip, overlaps it and causes it to pause. The page is paused regardless of this setting."
			),
		},
		[BrowserNewTabPlacementSettingId]: {
			type: 'string',
			enum: ['activeGroup', 'sideGroup', 'window'],
			enumDescriptions: [
				localize({ comment: ['This is the description for a setting.'], key: 'browser.newTabPlacement.activeGroup' }, "New browser tabs open in the currently active editor group."),
				localize({ comment: ['This is the description for a setting.'], key: 'browser.newTabPlacement.sideGroup' }, "New browser tabs open in a dedicated editor group to the side that is reused for subsequent tabs. The group is locked so other editors are not opened into it."),
				localize({ comment: ['This is the description for a setting.'], key: 'browser.newTabPlacement.window' }, "New browser tabs open in a dedicated window that is reused for subsequent tabs. The window is locked so other editors are not opened into it.")
			],
			default: 'activeGroup',
			markdownDescription: localize(
				{ comment: ['This is the description for a setting.'], key: 'browser.newTabPlacement' },
				"Controls where new Integrated Browser tabs are opened."
			),
			scope: ConfigurationScope.WINDOW,
		}
	}
});
