/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/customEditorOutline.css';
import { IconLabel } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { raceCancellation } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { createMatches, FuzzyScore } from '../../../../base/common/filters.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { SymbolKinds } from '../../../../editor/common/languages.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { localize } from '../../../../nls.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { SideBySideEditor } from '../../../browser/parts/editor/sideBySideEditor.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorPane } from '../../../common/editor.js';
import { IBreadcrumbsOutlineElement, IOutline, IOutlineCreator, IOutlineListConfig, IOutlineService, OutlineChangeEvent, OutlineConfigCollapseItemsValues, OutlineConfigKeys, OutlineTarget } from '../../../services/outline/browser/outline.js';
import { DocumentSymbolFilter } from '../../codeEditor/browser/outline/documentSymbolsTree.js';
import { ICustomEditorOutline, ICustomEditorOutlineSymbol } from '../common/customEditorOutline.js';
import { CustomEditorInput } from './customEditorInput.js';

/** A symbol of the outline of a custom editor, with its place in the tree. */
interface ICustomEditorOutlineEntry {
	readonly symbol: ICustomEditorOutlineSymbol;
	readonly parent: ICustomEditorOutlineEntry | undefined;
	readonly children: ICustomEditorOutlineEntry[];
	/** The position of the symbol in document order. */
	readonly index: number;
	readonly icon: ThemeIcon;
	readonly ariaLabel: string;
}

interface ICustomEditorOutlineTemplate {
	readonly iconClass: HTMLElement;
	readonly iconLabel: IconLabel;
}

class CustomEditorOutlineRenderer implements ITreeRenderer<ICustomEditorOutlineEntry, FuzzyScore, ICustomEditorOutlineTemplate> {

	static readonly templateId = 'CustomEditorOutlineRenderer';
	readonly templateId = CustomEditorOutlineRenderer.templateId;

	constructor(private readonly _showIcons: () => boolean) { }

	renderTemplate(container: HTMLElement): ICustomEditorOutlineTemplate {
		container.classList.add('custom-editor-outline-element');
		const iconClass = document.createElement('div');
		container.append(iconClass);
		const iconLabel = new IconLabel(container, { supportHighlights: true, hoverTargetOverride: container });
		return { iconClass, iconLabel };
	}

	renderElement(node: ITreeNode<ICustomEditorOutlineEntry, FuzzyScore>, _index: number, template: ICustomEditorOutlineTemplate): void {
		const { symbol, icon } = node.element;
		template.iconClass.className = this._showIcons() ? ['codicon-colored', ...ThemeIcon.asClassNameArray(icon)].join(' ') : '';
		template.iconLabel.setLabel(symbol.name, symbol.detail, {
			matches: createMatches(node.filterData),
			labelEscapeNewLines: true,
			title: symbol.detail ? localize('symbolTitle', "{0} ({1})", symbol.name, symbol.detail) : symbol.name,
		});
	}

	disposeTemplate(template: ICustomEditorOutlineTemplate): void {
		template.iconLabel.dispose();
	}
}

/**
 * The outline of a custom editor whose extension provides its symbols, for the Outline view, the
 * breadcrumbs and Go to Symbol in Editor.
 */
export class CustomEditorOutlineModel implements IOutline<ICustomEditorOutlineEntry> {

	readonly outlineKind = 'customEditor';
	readonly config: IOutlineListConfig<ICustomEditorOutlineEntry>;

	private readonly _disposables = new DisposableStore();
	private readonly _onDidChange = this._disposables.add(new Emitter<OutlineChangeEvent>());
	readonly onDidChange = this._onDidChange.event;

	private _symbols: readonly ICustomEditorOutlineSymbol[] | undefined;
	private _entries: ICustomEditorOutlineEntry[] = [];
	private _allEntries: ICustomEditorOutlineEntry[] = [];

	constructor(
		private readonly _outline: ICustomEditorOutline,
		readonly uri: URI | undefined,
		target: OutlineTarget,
		/** Prepares the editor to reveal a symbol, e.g. pins or focuses it as `options` ask to. */
		private readonly _willReveal: (options: IEditorOptions) => void,
		@ITextResourceConfigurationService configurationService: ITextResourceConfigurationService,
	) {
		this._update();
		this._disposables.add(_outline.onDidChange(() => this._onDidChange.fire(this._update() ? {} : { affectOnlyActiveElement: true })));
		this._disposables.add(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(uri, 'outline') || e.affectsConfiguration(uri, 'breadcrumbs')) {
				this._onDidChange.fire({});
			}
		}));
		const isShown = (entry: ICustomEditorOutlineEntry, view: 'outline' | 'breadcrumbs') => configurationService.getValue<boolean>(uri, `${view}.${DocumentSymbolFilter.kindToConfigName[entry.symbol.kind]}`) !== false;
		const view = target === OutlineTarget.OutlinePane ? 'outline' : target === OutlineTarget.Breadcrumbs ? 'breadcrumbs' : undefined;
		const collapseItems = configurationService.getValue<OutlineConfigCollapseItemsValues>(uri, OutlineConfigKeys.collapseItems);
		this.config = {
			treeDataSource: { getChildren: element => hasKey(element, { symbol: true }) ? element.children : this._entries },
			quickPickDataSource: {
				getQuickPickElements: () => this._allEntries.map(entry => ({
					element: entry,
					// The quick pick takes codicons in the label but not in `iconClasses`
					label: `$(${entry.icon.id}) ${escapeIcons(entry.symbol.name)}`,
					description: entry.symbol.detail,
					ariaLabel: entry.ariaLabel,
				})),
			},
			breadcrumbsDataSource: {
				getBreadcrumbElements: () => {
					const path: IBreadcrumbsOutlineElement<ICustomEditorOutlineEntry>[] = [];
					for (let entry = this.activeElement; entry; entry = entry.parent) {
						path.unshift({ element: entry, label: entry.symbol.name });
					}
					const hidden = path.findIndex(({ element }) => !isShown(element, 'breadcrumbs'));
					return hidden === -1 ? path : path.slice(0, hidden);
				},
			},
			delegate: { getHeight: () => 22, getTemplateId: () => CustomEditorOutlineRenderer.templateId },
			renderers: [new CustomEditorOutlineRenderer(() => configurationService.getValue<boolean>(uri, OutlineConfigKeys.icons) !== false)],
			comparator: {
				compareByPosition: (a, b) => a.index - b.index,
				compareByType: (a, b) => a.symbol.kind - b.symbol.kind || a.index - b.index,
				compareByName: (a, b) => a.symbol.name.localeCompare(b.symbol.name) || a.index - b.index,
			},
			options: {
				collapseByDefault: target === OutlineTarget.Breadcrumbs || (target === OutlineTarget.OutlinePane && collapseItems === OutlineConfigCollapseItemsValues.Collapsed),
				expandOnlyOnTwistieClick: true,
				multipleSelectionSupport: false,
				accessibilityProvider: {
					getAriaLabel: entry => entry.ariaLabel,
					getWidgetAriaLabel: () => localize('customEditorOutline', "Outline"),
				},
				identityProvider: { getId: entry => entry.index },
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: entry => entry.symbol.name },
				filter: view ? { filter: entry => isShown(entry, view) } : undefined,
			},
		};
	}

	get isEmpty(): boolean {
		return this._entries.length === 0;
	}

	get activeElement(): ICustomEditorOutlineEntry | undefined {
		const active = this._outline.activeSymbol;
		return active && this._allEntries.find(entry => entry.symbol === active);
	}

	/** Creates the entries again when the outline has new symbols, and returns whether it has. */
	private _update(): boolean {
		if (this._outline.symbols === this._symbols) {
			return false;
		}
		this._symbols = this._outline.symbols;
		const all: ICustomEditorOutlineEntry[] = [];
		const create = (symbols: readonly ICustomEditorOutlineSymbol[], parent: ICustomEditorOutlineEntry | undefined): ICustomEditorOutlineEntry[] => symbols.map(symbol => {
			const ariaLabel = symbol.detail ? `${symbol.name}, ${symbol.detail}` : symbol.name;
			const entry: ICustomEditorOutlineEntry = { symbol, parent, children: [], index: all.length, icon: SymbolKinds.toIcon(symbol.kind), ariaLabel };
			all.push(entry);
			entry.children.push(...create(symbol.children ?? [], entry));
			return entry;
		});
		this._entries = create(this._symbols, undefined);
		this._allEntries = all;
		return true;
	}

	async reveal(entry: ICustomEditorOutlineEntry, options: IEditorOptions, _sideBySide: boolean, _select: boolean): Promise<void> {
		// Opening to the side is not supported: the symbol is revealed in this editor
		this._willReveal(options);
		await this._outline.revealSymbol(entry.symbol, !!options.preserveFocus);
	}

	preview(_entry: ICustomEditorOutlineEntry): IDisposable {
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
export class CustomEditorOutlineCreator extends Disposable implements IOutlineCreator<IEditorPane, ICustomEditorOutlineEntry>, IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.customEditorOutlineCreator';

	constructor(
		@IOutlineService outlineService: IOutlineService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._register(outlineService.registerOutlineCreator(this));
	}

	matches(candidate: IEditorPane): candidate is IEditorPane {
		return !!getCustomEditorInput(candidate)?.outline;
	}

	async createOutline(pane: IEditorPane, target: OutlineTarget, token: CancellationToken): Promise<IOutline<ICustomEditorOutlineEntry> | undefined> {
		const input = getCustomEditorInput(pane);
		const resolving = input?.outline;
		// The extension may still be resolving the outline
		const outline = resolving && await raceCancellation(resolving, token);
		if (!input || !outline || token.isCancellationRequested || input.outline !== resolving) {
			return undefined;
		}
		// The editor in the group, which is a comparison when the custom editor is a side of one
		const { group, input: editor } = pane;
		return this._instantiationService.createInstance(CustomEditorOutlineModel, outline, input.resource, target, (options: IEditorOptions) => {
			if (options.pinned && editor) {
				group.pinEditor(editor);
			}
			if (!options.preserveFocus) {
				group.focus();
			}
		});
	}
}

/** Returns the custom editor of `pane`, or in a comparison, of the side that was focused last. */
function getCustomEditorInput(pane: IEditorPane): CustomEditorInput | undefined {
	const input = (pane instanceof SideBySideEditor ? pane.getLastFocusedEditorPane() : pane)?.input;
	return input instanceof CustomEditorInput ? input : undefined;
}
