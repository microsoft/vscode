/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/customEditorOutline.css';
import { IconLabel, IIconLabelValueOptions } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { IDataSource, ITreeFilter, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { disposableTimeout, raceCancellation } from '../../../../base/common/async.js';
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
	private _outlineDisposed = false;

	constructor(
		private readonly _outline: ICustomEditorOutline,
		readonly uri: URI | undefined,
		target: OutlineTarget,
		/** Reveals an entry in another editor of the document to the side, and returns `false` where there can't be one. */
		private readonly _revealAside: ((entry: CustomEditorOutlineEntry, options: IEditorOptions) => Promise<boolean>) | undefined,
		/** Prepares the editor of the outline to reveal an entry in place, e.g. pins it when `options` ask to. */
		private readonly _willRevealInPlace: ((options: IEditorOptions) => void) | undefined,
		@ITextResourceConfigurationService private readonly _configurationService: ITextResourceConfigurationService,
	) {
		this._update();
		this._disposables.add(_outline.onDidChange(() => this._onDidChange.fire(this._update() ? {} : { affectOnlyActiveElement: true })));
		this._disposables.add(_outline.onDidDispose(() => {
			this._outlineDisposed = true;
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
				// JSON delimits any name, even one with an unpaired surrogate, which URI encoding throws on
				const entry = new CustomEditorOutlineEntry(symbol, parent, all.length, `${parent?.id ?? ''}/${occurrence}:${JSON.stringify(symbol.name)}`);
				all.push(entry);
				entry.children.push(...create(symbol.children ?? [], entry));
				return entry;
			});
		};
		this._entries = create(symbols, undefined);
		this._allEntries = all;
		return true;
	}

	/**
	 * Returns the entry with `id` once the outline has it, e.g. when the editor loaded its document, or
	 * `undefined` when the outline is disposed or `token` is cancelled first.
	 */
	async findEntry(id: string, token: CancellationToken): Promise<CustomEditorOutlineEntry | undefined> {
		const store = new DisposableStore();
		try {
			return await new Promise<CustomEditorOutlineEntry | undefined>(resolve => {
				const find = () => {
					const entry = this._allEntries.find(entry => entry.id === id);
					if (entry || this._outlineDisposed || token.isCancellationRequested) {
						resolve(entry);
					}
				};
				store.add(this.onDidChange(find));
				store.add(token.onCancellationRequested(() => resolve(undefined)));
				find();
			});
		} finally {
			store.dispose();
		}
	}

	async reveal(entry: CustomEditorOutlineEntry, options: IEditorOptions, sideBySide: boolean, _select: boolean): Promise<void> {
		if (sideBySide && await this._revealAside?.(entry, options)) {
			return;
		}
		this._willRevealInPlace?.(options);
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

	/** How long opening a symbol to the side waits for the other editor to open and have the symbol. */
	private static readonly _revealAsideTimeout = 30_000;

	private _revealRequests = 0;
	/**
	 * The latest request to reveal a symbol in each editor, to the side or in place, which cancels an
	 * older one that waits to reveal its symbol there.
	 */
	private readonly _latestReveals = new WeakMap<CustomEditorInput, { readonly request: number; readonly cts: CancellationTokenSource | undefined }>();

	constructor(
		@IOutlineService outlineService: IOutlineService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._register(outlineService.registerOutlineCreator(this));
	}

	matches(candidate: IEditorPane): candidate is IEditorPane {
		return !!getCustomEditorInput(candidate)?.outline;
	}

	async createOutline(pane: IEditorPane, target: OutlineTarget, token: CancellationToken): Promise<IOutline<CustomEditorOutlineEntry> | undefined> {
		const input = getCustomEditorInput(pane);
		const outline = input && await this._resolveOutline(input, token);
		if (!input || !outline) {
			return undefined;
		}
		// The editor in the group, which is a comparison when the custom editor is a side of one
		const { group, input: editor } = pane;
		const pin = (options: IEditorOptions) => {
			if (options.pinned && editor) {
				group.pinEditor(editor);
			}
		};
		const willRevealInPlace = (options: IEditorOptions) => {
			// The symbol that the user chose in the editor replaces any that waits to be revealed there
			this._claimReveal(input, ++this._revealRequests, undefined);
			pin(options);
		};
		return this._instantiationService.createInstance(CustomEditorOutlineModel, outline, input.resource, target, (entry, options) => this._revealAside(input, outline, entry, options, pin), willRevealInPlace);
	}

	/**
	 * Makes `request` the latest request to reveal a symbol in `input`, which cancels an older one that
	 * waits to reveal its symbol there, and returns `false` when a newer one came first.
	 */
	private _claimReveal(input: CustomEditorInput, request: number, cts: CancellationTokenSource | undefined): boolean {
		const latest = this._latestReveals.get(input);
		if (latest && latest.request > request) {
			return false;
		}
		latest?.cts?.cancel();
		this._latestReveals.set(input, { request, cts });
		return true;
	}

	/**
	 * Returns the outline of `input` once the extension resolved it, or `undefined` if it has none.
	 */
	private async _resolveOutline(input: CustomEditorInput, token: CancellationToken): Promise<ICustomEditorOutline | undefined> {
		if (!input.outline) {
			return undefined;
		}
		// The extension may still be resolving the outline
		const outline = await raceCancellation(Promise.resolve(input.outline), token);
		return outline && !token.isCancellationRequested && input.outline === outline ? outline : undefined;
	}

	/**
	 * Opens another editor of the document of `input` to the side, like text editors do, and reveals
	 * `entry` in it once its outline has the same symbol. Returns `false` to reveal it in place instead
	 * where there can't be another editor, when the provider doesn't allow one or the window has a single
	 * editor group. When opening to the side shows `input` itself, reveals `entry` in its `outline` and
	 * pins it with `pin` as `options` ask to, unless the user chose another symbol there meanwhile.
	 */
	private async _revealAside(input: CustomEditorInput, outline: ICustomEditorOutline, entry: CustomEditorOutlineEntry, options: IEditorOptions, pin: (options: IEditorOptions) => void): Promise<boolean> {
		if (!this._editorGroupsService.supportsSplitting || input.hasCapability(EditorInputCapabilities.Singleton)) {
			return false;
		}
		const request = ++this._revealRequests;
		const store = new DisposableStore();
		const cts = store.add(new CancellationTokenSource());
		// The editor may take long to open, and its document may never have the symbol, e.g. when it
		// doesn't load
		disposableTimeout(() => cts.cancel(), CustomEditorOutlineCreator._revealAsideTimeout, store);
		try {
			// Pinning waits until the symbol is known to be revealed in the editor: opening to the side may
			// show the editor itself, for which the user may have chosen another symbol meanwhile
			const { pinned, ...openOptions } = options;
			const pane = await raceCancellation(this._editorService.openEditor({ resource: input.resource, options: { ...openOptions, override: input.viewType } }, SIDE_GROUP), cts.token);
			// Too late, or another editor opened in the group instead, which leaves none to reveal the symbol in
			if (!pane || cts.token.isCancellationRequested) {
				return true;
			}
			const sideInput = getCustomEditorInput(pane);
			// Only the symbol that the user chose last for the editor is revealed there
			if (!sideInput || !this._claimReveal(sideInput, request, cts)) {
				return true;
			}
			// Without taking the focus back if the user moved on while the editor opened or the document loaded
			const preserveFocus = () => !!options.preserveFocus || !(this._editorService.activeEditorPane === pane && this._layoutService.hasFocus(Parts.EDITOR_PART));
			if (sideInput === input) {
				// Opening to the side showed the editor itself, where the symbol is revealed in place
				pin(options);
				await raceCancellation(outline.revealSymbol(entry.symbol, preserveFocus(), cts.token), cts.token);
				return true;
			}
			if (pinned && pane.input) {
				pane.group.pinEditor(pane.input);
			}
			store.add(sideInput.onWillDispose(() => cts.cancel()));
			// Once the editor is resolved, it has its outline, or a promise of it while the extension
			// resolves it, unless the extension provides none. The editor shows why it can't be resolved
			await raceCancellation(sideInput.resolve(), cts.token).catch(() => undefined);
			const sideOutline = await this._resolveOutline(sideInput, cts.token);
			if (!sideOutline) {
				return true;
			}
			const model = store.add(this._instantiationService.createInstance(CustomEditorOutlineModel, sideOutline, sideInput.resource, OutlineTarget.QuickPick, undefined, undefined));
			// The extension finds the symbols once the document loaded, and may add them over time
			const target = await model.findEntry(entry.id, cts.token);
			if (target && !cts.token.isCancellationRequested) {
				await raceCancellation(sideOutline.revealSymbol(target.symbol, preserveFocus(), cts.token), cts.token);
			}
			return true;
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
