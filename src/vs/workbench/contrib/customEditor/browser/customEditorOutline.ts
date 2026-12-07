/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/customEditorOutline.css';
import { IconLabel, IIconLabelValueOptions } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { IDataSource, ITreeFilter, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { raceCancellation } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { createMatches, FuzzyScore } from '../../../../base/common/filters.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { SymbolKinds } from '../../../../editor/common/languages.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { localize } from '../../../../nls.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchDataTreeOptions } from '../../../../platform/list/browser/listService.js';
import { SideBySideEditor } from '../../../browser/parts/editor/sideBySideEditor.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { EditorInputCapabilities, IEditorPane } from '../../../common/editor.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IBreadcrumbsDataSource, IBreadcrumbsOutlineElement, IOutline, IOutlineComparator, IOutlineCreator, IOutlineListConfig, IOutlineService, IQuickPickDataSource, IQuickPickOutlineElement, OutlineChangeEvent, OutlineConfigCollapseItemsValues, OutlineConfigKeys, OutlineTarget } from '../../../services/outline/browser/outline.js';
import { DocumentSymbolFilter } from '../../codeEditor/browser/outline/documentSymbolsTree.js';
import { ICustomEditorOutline, ICustomEditorOutlineSymbol } from '../common/customEditorOutline.js';
import { CustomEditorInput } from './customEditorInput.js';

/**
 * A symbol of the outline of a custom editor, with its place in the tree.
 */
export class CustomEditorOutlineEntry {

	readonly children: CustomEditorOutlineEntry[] = [];

	constructor(
		readonly symbol: ICustomEditorOutlineSymbol,
		readonly parent: CustomEditorOutlineEntry | undefined,
		/** The position of the symbol in document order. */
		readonly index: number,
		/**
		 * Identifies the entry across updates of the symbols, by its parent, its name and how many of its
		 * previous siblings have the same name.
		 */
		readonly id: string,
	) { }

	get icon(): ThemeIcon {
		return SymbolKinds.toIcon(this.symbol.kind);
	}

	get ariaLabel(): string {
		return this.symbol.detail ? `${this.symbol.name}, ${this.symbol.detail}` : this.symbol.name;
	}
}

class CustomEditorOutlineVirtualDelegate implements IListVirtualDelegate<CustomEditorOutlineEntry> {
	getHeight(): number {
		return 22;
	}
	getTemplateId(): string {
		return CustomEditorOutlineRenderer.templateId;
	}
}

interface ICustomEditorOutlineTemplate {
	readonly iconClass: HTMLElement;
	readonly iconLabel: IconLabel;
}

class CustomEditorOutlineRenderer implements ITreeRenderer<CustomEditorOutlineEntry, FuzzyScore, ICustomEditorOutlineTemplate> {

	static readonly templateId = 'CustomEditorOutlineRenderer';
	readonly templateId = CustomEditorOutlineRenderer.templateId;

	constructor(private readonly _showIcons: () => boolean) { }

	renderTemplate(container: HTMLElement): ICustomEditorOutlineTemplate {
		container.classList.add('custom-editor-outline-element');
		const iconClass = document.createElement('div');
		container.append(iconClass);
		const iconLabel = new IconLabel(container, { supportHighlights: true, supportDescriptionHighlights: false, hoverTargetOverride: container });
		return { iconClass, iconLabel };
	}

	renderElement(node: ITreeNode<CustomEditorOutlineEntry, FuzzyScore>, _index: number, template: ICustomEditorOutlineTemplate): void {
		const { symbol } = node.element;
		const options: IIconLabelValueOptions = {
			matches: createMatches(node.filterData),
			labelEscapeNewLines: true,
			title: symbol.detail ? localize('symbolTitle', "{0} ({1})", symbol.name, symbol.detail) : symbol.name,
		};
		template.iconClass.className = this._showIcons() ? ['custom-editor-outline-element-icon', 'codicon-colored', ...ThemeIcon.asClassNameArray(node.element.icon)].join(' ') : '';
		template.iconLabel.setLabel(symbol.name, symbol.detail, options);
	}

	disposeTemplate(template: ICustomEditorOutlineTemplate): void {
		template.iconLabel.dispose();
	}
}

/**
 * Hides the symbols of the kinds that the Outline view or the breadcrumbs are set not to show.
 */
class CustomEditorOutlineFilter implements ITreeFilter<CustomEditorOutlineEntry> {
	constructor(private readonly _isShown: (symbol: ICustomEditorOutlineSymbol) => boolean) { }
	filter(element: CustomEditorOutlineEntry): boolean {
		return this._isShown(element.symbol);
	}
}

class CustomEditorOutlineAccessibility implements IListAccessibilityProvider<CustomEditorOutlineEntry> {
	getAriaLabel(element: CustomEditorOutlineEntry): string {
		return element.ariaLabel;
	}
	getWidgetAriaLabel(): string {
		return localize('customEditorOutline', "Outline");
	}
}

class CustomEditorOutlineComparator implements IOutlineComparator<CustomEditorOutlineEntry> {
	compareByPosition(a: CustomEditorOutlineEntry, b: CustomEditorOutlineEntry): number {
		return a.index - b.index;
	}
	compareByType(a: CustomEditorOutlineEntry, b: CustomEditorOutlineEntry): number {
		return a.symbol.kind - b.symbol.kind || a.index - b.index;
	}
	compareByName(a: CustomEditorOutlineEntry, b: CustomEditorOutlineEntry): number {
		return a.symbol.name.localeCompare(b.symbol.name) || a.index - b.index;
	}
}

class CustomEditorOutlineTreeDataSource implements IDataSource<CustomEditorOutlineModel, CustomEditorOutlineEntry> {
	getChildren(element: CustomEditorOutlineModel | CustomEditorOutlineEntry): Iterable<CustomEditorOutlineEntry> {
		return element instanceof CustomEditorOutlineModel ? element.entries : element.children;
	}
}

class CustomEditorOutlineQuickPickDataSource implements IQuickPickDataSource<CustomEditorOutlineEntry> {
	constructor(private readonly _outline: CustomEditorOutlineModel) { }
	getQuickPickElements(): IQuickPickOutlineElement<CustomEditorOutlineEntry>[] {
		return this._outline.allEntries.map(entry => ({
			element: entry,
			// The quick pick takes codicons in the label but not in `iconClasses`
			label: `$(${entry.icon.id}) ${escapeIcons(entry.symbol.name)}`,
			description: entry.symbol.detail,
			ariaLabel: entry.ariaLabel,
		}));
	}
}

class CustomEditorOutlineBreadcrumbsDataSource implements IBreadcrumbsDataSource<CustomEditorOutlineEntry> {
	constructor(
		private readonly _outline: CustomEditorOutlineModel,
		private readonly _isShown: (symbol: ICustomEditorOutlineSymbol) => boolean,
	) { }
	getBreadcrumbElements(): readonly IBreadcrumbsOutlineElement<CustomEditorOutlineEntry>[] {
		const path: CustomEditorOutlineEntry[] = [];
		for (let entry = this._outline.activeElement; entry; entry = entry.parent) {
			path.unshift(entry);
		}
		// Like in text editors, the path ends before the first symbol that the breadcrumbs don't show
		const shown = path.findIndex(entry => !this._isShown(entry.symbol));
		return path.slice(0, shown === -1 ? undefined : shown).map(entry => ({ element: entry, label: entry.symbol.name }));
	}
}

/**
 * The outline of a custom editor whose extension provides its symbols, for the Outline view, the
 * breadcrumbs and Go to Symbol in Editor.
 */
export class CustomEditorOutlineModel implements IOutline<CustomEditorOutlineEntry> {

	readonly outlineKind = 'customEditor';
	readonly config: IOutlineListConfig<CustomEditorOutlineEntry>;

	private readonly _disposables = new DisposableStore();
	private readonly _onDidChange = this._disposables.add(new Emitter<OutlineChangeEvent>());
	readonly onDidChange: Event<OutlineChangeEvent> = this._onDidChange.event;

	private _entries: CustomEditorOutlineEntry[] = [];
	private _allEntries: CustomEditorOutlineEntry[] = [];
	/** The symbols of the outline that the entries are for. */
	private _symbols: readonly ICustomEditorOutlineSymbol[] | undefined;

	constructor(
		private readonly _outline: ICustomEditorOutline,
		readonly uri: URI | undefined,
		target: OutlineTarget,
		/** Reveals an entry in another editor of the document to the side, or in place where there can't be one. */
		private readonly _revealAside: ((entry: CustomEditorOutlineEntry, options: IEditorOptions) => Promise<void>) | undefined,
		@ITextResourceConfigurationService private readonly _configurationService: ITextResourceConfigurationService,
	) {
		this._update();
		this._disposables.add(_outline.onDidChange(() => this._onDidChange.fire(this._update() ? {} : { affectOnlyActiveElement: true })));
		this._disposables.add(_outline.onDidDispose(() => {
			this._entries = [];
			this._allEntries = [];
			this._onDidChange.fire({});
		}));
		// The settings that filter the symbols and show their icons
		this._disposables.add(_configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(uri, 'outline') || e.affectsConfiguration(uri, 'breadcrumbs')) {
				this._onDidChange.fire({});
			}
		}));

		const collapseItems = _configurationService.getValue<OutlineConfigCollapseItemsValues>(uri, OutlineConfigKeys.collapseItems);
		const options: IWorkbenchDataTreeOptions<CustomEditorOutlineEntry, FuzzyScore> = {
			collapseByDefault: target === OutlineTarget.Breadcrumbs || (target === OutlineTarget.OutlinePane && collapseItems === OutlineConfigCollapseItemsValues.Collapsed),
			expandOnlyOnTwistieClick: true,
			multipleSelectionSupport: false,
			accessibilityProvider: new CustomEditorOutlineAccessibility(),
			identityProvider: { getId: element => element.id },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: element => element.symbol.name },
			filter: target === OutlineTarget.OutlinePane
				? new CustomEditorOutlineFilter(symbol => this._isShown(symbol, 'outline'))
				: target === OutlineTarget.Breadcrumbs
					? new CustomEditorOutlineFilter(symbol => this._isShown(symbol, 'breadcrumbs'))
					: undefined,
		};
		this.config = {
			treeDataSource: new CustomEditorOutlineTreeDataSource(),
			quickPickDataSource: new CustomEditorOutlineQuickPickDataSource(this),
			breadcrumbsDataSource: new CustomEditorOutlineBreadcrumbsDataSource(this, symbol => this._isShown(symbol, 'breadcrumbs')),
			delegate: new CustomEditorOutlineVirtualDelegate(),
			renderers: [new CustomEditorOutlineRenderer(() => _configurationService.getValue<boolean>(uri, OutlineConfigKeys.icons) !== false)],
			comparator: new CustomEditorOutlineComparator(),
			options,
		};
	}

	/**
	 * Whether the Outline view or the breadcrumbs are set to show the symbols of the kind of `symbol`.
	 */
	private _isShown(symbol: ICustomEditorOutlineSymbol, view: 'outline' | 'breadcrumbs'): boolean {
		return this._configurationService.getValue<boolean>(this.uri, `${view}.${DocumentSymbolFilter.kindToConfigName[symbol.kind]}`) !== false;
	}

	/**
	 * The top-level entries.
	 */
	get entries(): readonly CustomEditorOutlineEntry[] {
		return this._entries;
	}

	/**
	 * All the entries, in document order.
	 */
	get allEntries(): readonly CustomEditorOutlineEntry[] {
		return this._allEntries;
	}

	get isEmpty(): boolean {
		return this._entries.length === 0;
	}

	get activeElement(): CustomEditorOutlineEntry | undefined {
		const active = this._outline.activeSymbol;
		return active && this._allEntries.find(entry => entry.symbol.id === active.id);
	}

	/**
	 * Creates the entries again when the outline has new symbols, and returns whether it has.
	 */
	private _update(): boolean {
		const symbols = this._outline.symbols;
		if (symbols === this._symbols) {
			return false;
		}
		this._symbols = symbols;
		const all: CustomEditorOutlineEntry[] = [];
		const create = (symbols: readonly ICustomEditorOutlineSymbol[], parent: CustomEditorOutlineEntry | undefined): CustomEditorOutlineEntry[] => {
			const names = new Map<string, number>();
			return symbols.map(symbol => {
				const occurrence = names.get(symbol.name) ?? 0;
				names.set(symbol.name, occurrence + 1);
				const entry = new CustomEditorOutlineEntry(symbol, parent, all.length, `${parent?.id ?? ''}/${occurrence}:${encodeURIComponent(symbol.name)}`);
				all.push(entry);
				entry.children.push(...create(symbol.children ?? [], entry));
				return entry;
			});
		};
		this._entries = create(symbols, undefined);
		this._allEntries = all;
		return true;
	}

	async reveal(entry: CustomEditorOutlineEntry, options: IEditorOptions, sideBySide: boolean, _select: boolean): Promise<void> {
		if (sideBySide && this._revealAside) {
			return this._revealAside(entry, options);
		}
		await this._outline.revealSymbol(entry.symbol, !!options.preserveFocus, CancellationToken.None);
	}

	preview(_entry: CustomEditorOutlineEntry): IDisposable {
		return Disposable.None;
	}

	captureViewState(): IDisposable {
		return Disposable.None;
	}

	dispose(): void {
		this._disposables.dispose();
	}
}

/**
 * Shows the outlines that extensions provide for custom editors in the Outline view, in the
 * breadcrumbs and in Go to Symbol in Editor.
 */
export class CustomEditorOutlineCreator extends Disposable implements IOutlineCreator<IEditorPane, CustomEditorOutlineEntry>, IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.customEditorOutlineCreator';

	constructor(
		@IOutlineService private readonly _outlineService: IOutlineService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._register(_outlineService.registerOutlineCreator(this));
	}

	matches(candidate: IEditorPane): candidate is IEditorPane {
		return !!getCustomEditorInput(candidate)?.outline;
	}

	async createOutline(pane: IEditorPane, target: OutlineTarget, token: CancellationToken): Promise<IOutline<CustomEditorOutlineEntry> | undefined> {
		const input = getCustomEditorInput(pane);
		return input && this._createModel(input, target, token);
	}

	private async _createModel(input: CustomEditorInput, target: OutlineTarget, token: CancellationToken): Promise<CustomEditorOutlineModel | undefined> {
		if (!input.outline) {
			return undefined;
		}
		// The extension may still be resolving the outline
		const outline = await raceCancellation(Promise.resolve(input.outline), token);
		if (!outline || token.isCancellationRequested || input.outline !== outline) {
			return undefined;
		}
		const revealAside = (entry: CustomEditorOutlineEntry, options: IEditorOptions) => this._revealAside(input, outline, entry, options);
		return this._instantiationService.createInstance(CustomEditorOutlineModel, outline, input.resource, target, revealAside);
	}

	/**
	 * Opens another editor of the document of `input` to the side, like text editors do, and reveals
	 * `entry` in it once its outline has the same symbol. Where there can't be another editor, e.g.
	 * when the provider doesn't allow one or the window has a single editor group, reveals it in place.
	 */
	private async _revealAside(input: CustomEditorInput, outline: ICustomEditorOutline, entry: CustomEditorOutlineEntry, options: IEditorOptions): Promise<void> {
		const canOpenAside = this._editorGroupsService.supportsSplitting && !input.hasCapability(EditorInputCapabilities.Singleton);
		const pane = canOpenAside ? await this._editorService.openEditor({ resource: input.resource, options: { ...options, override: input.viewType } }, SIDE_GROUP) : undefined;
		const sideInput = pane && getCustomEditorInput(pane);
		if (!sideInput || sideInput === input) {
			return outline.revealSymbol(entry.symbol, !!options.preserveFocus, CancellationToken.None);
		}
		const store = new DisposableStore();
		const cts = store.add(new CancellationTokenSource());
		store.add(sideInput.onWillDispose(() => cts.cancel()));
		try {
			// The extension resolves the outline of the editor, and then the symbols of the document
			while (!sideInput.outline && !cts.token.isCancellationRequested) {
				await raceCancellation(Event.toPromise(this._outlineService.onDidChange, store), cts.token);
			}
			const model = await this._createModel(sideInput, OutlineTarget.QuickPick, cts.token);
			if (!model) {
				return;
			}
			store.add(model);
			if (model.isEmpty) {
				await raceCancellation(Event.toPromise(Event.filter(model.onDidChange, () => !model.isEmpty), store), cts.token);
			}
			const target = model.allEntries.find(other => other.id === entry.id);
			if (target && !cts.token.isCancellationRequested) {
				// Without taking the focus back if the user moved on while the document loaded
				const movedOn = !(this._editorService.activeEditorPane === pane && this._layoutService.hasFocus(Parts.EDITOR_PART));
				await model.reveal(target, { preserveFocus: !!options.preserveFocus || movedOn }, false, false);
			}
		} finally {
			store.dispose();
		}
	}
}

/**
 * Returns the custom editor of `pane`, or in a comparison, of the side that was focused last.
 */
function getCustomEditorInput(pane: IEditorPane): CustomEditorInput | undefined {
	const input = (pane instanceof SideBySideEditor ? pane.getLastFocusedEditorPane() : pane)?.input;
	return input instanceof CustomEditorInput ? input : undefined;
}
