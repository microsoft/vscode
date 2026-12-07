/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../codeEditor/browser/outline/documentSymbolsTree.css';
import { $, append } from '../../../../base/browser/dom.js';
import { IconLabel } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { Event } from '../../../../base/common/event.js';
import { createMatches, FuzzyScore } from '../../../../base/common/filters.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { SymbolKinds } from '../../../../editor/common/languages.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorPane } from '../../../common/editor.js';
import { IOutline, IOutlineCreator, IOutlineListConfig, IOutlineService, OutlineChangeEvent, OutlineConfigCollapseItemsValues, OutlineConfigKeys } from '../../../services/outline/browser/outline.js';
import { CustomEditorOutline, ICustomEditorOutlineSymbol } from '../common/customEditorOutline.js';
import { CustomEditorInput } from './customEditorInput.js';

interface ICustomEditorOutlineTemplate { readonly iconClass: HTMLElement; readonly label: IconLabel }

class CustomEditorOutlineRenderer implements ITreeRenderer<ICustomEditorOutlineSymbol, FuzzyScore, ICustomEditorOutlineTemplate> {

	readonly templateId = 'customEditorOutline';

	renderTemplate(container: HTMLElement): ICustomEditorOutlineTemplate {
		container.classList.add('outline-element');
		return { iconClass: append(container, $('.outline-element-icon')), label: new IconLabel(container, { supportHighlights: true }) };
	}

	renderElement({ element, filterData }: ITreeNode<ICustomEditorOutlineSymbol, FuzzyScore>, _index: number, { iconClass, label }: ICustomEditorOutlineTemplate): void {
		iconClass.className = ['outline-element-icon', 'codicon-colored', ...ThemeIcon.asClassNameArray(SymbolKinds.toIcon(element.kind))].join(' ');
		label.setLabel(element.name, element.detail, { matches: createMatches(filterData) });
	}

	disposeTemplate({ label }: ICustomEditorOutlineTemplate): void {
		label.dispose();
	}
}

function getAriaLabel(symbol: ICustomEditorOutlineSymbol): string {
	return symbol.detail ? localize('symbolAriaLabel', "{0}, {1}", symbol.name, symbol.detail) : symbol.name;
}

/** Returns `symbol` and its ancestors, outermost first: with ids in preorder, each is the last of its level whose id isn't after it. */
function getPath(symbols: readonly ICustomEditorOutlineSymbol[], symbol: ICustomEditorOutlineSymbol): ICustomEditorOutlineSymbol[] {
	const ancestor = symbols.findLast(candidate => candidate.id <= symbol.id) ?? symbol;
	return ancestor === symbol ? [symbol] : [ancestor, ...getPath(ancestor.children ?? [], symbol)];
}

/** The outline that an extension provides for a custom editor, in the Outline view, the breadcrumbs or Go to Symbol in Editor. */
export class CustomEditorOutlineModel implements IOutline<ICustomEditorOutlineSymbol> {

	readonly outlineKind = 'customEditor';
	readonly config: IOutlineListConfig<ICustomEditorOutlineSymbol>;
	readonly onDidChange: Event<OutlineChangeEvent>;

	constructor(
		private readonly _outline: CustomEditorOutline,
		readonly uri: URI,
		collapseByDefault: boolean,
		private readonly _focusEditor: () => void,
	) {
		this.onDidChange = _outline.onDidChange;
		this.config = {
			treeDataSource: { getChildren: element => element === this ? _outline.symbols : (element as ICustomEditorOutlineSymbol).children ?? [] },
			quickPickDataSource: {
				getQuickPickElements: () => _outline.allSymbols.map(symbol => ({
					element: symbol,
					// The quick pick shows codicons in the label but not in `iconClasses`
					label: `$(${SymbolKinds.toIcon(symbol.kind).id}) ${escapeIcons(symbol.name)}`,
					description: symbol.detail,
					ariaLabel: getAriaLabel(symbol),
				})),
			},
			breadcrumbsDataSource: { getBreadcrumbElements: () => (_outline.activeSymbol ? getPath(_outline.symbols, _outline.activeSymbol) : []).map(symbol => ({ element: symbol, label: symbol.name })) },
			delegate: { getHeight: () => 22, getTemplateId: () => 'customEditorOutline' },
			renderers: [new CustomEditorOutlineRenderer()],
			comparator: {
				compareByPosition: (a, b) => a.id - b.id,
				compareByType: (a, b) => a.kind - b.kind || a.id - b.id,
				compareByName: (a, b) => a.name.localeCompare(b.name) || a.id - b.id,
			},
			options: {
				collapseByDefault,
				accessibilityProvider: { getAriaLabel, getWidgetAriaLabel: () => localize('customEditorOutline', "Outline") },
				identityProvider: { getId: symbol => symbol.id },
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: symbol => symbol.name },
			},
		};
	}

	get isEmpty(): boolean {
		return this._outline.symbols.length === 0;
	}

	get activeElement(): ICustomEditorOutlineSymbol | undefined {
		return this._outline.activeSymbol;
	}

	async reveal(symbol: ICustomEditorOutlineSymbol, options: IEditorOptions): Promise<void> {
		if (!options.preserveFocus) {
			this._focusEditor();
		}
		await this._outline.revealSymbol(symbol);
	}

	preview(): IDisposable {
		return Disposable.None;
	}

	captureViewState(): IDisposable {
		return Disposable.None;
	}

	dispose(): void { }
}

/** Creates the outlines that extensions provide for custom editors. */
export class CustomEditorOutlineCreator extends Disposable implements IOutlineCreator<IEditorPane, ICustomEditorOutlineSymbol>, IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.customEditorOutlineCreator';

	constructor(@IOutlineService outlineService: IOutlineService, @IConfigurationService private readonly _configurationService: IConfigurationService) {
		super();
		this._register(outlineService.registerOutlineCreator(this));
	}

	matches(candidate: IEditorPane): candidate is IEditorPane {
		return candidate.input instanceof CustomEditorInput && !!candidate.input.outline;
	}

	async createOutline(pane: IEditorPane): Promise<IOutline<ICustomEditorOutlineSymbol> | undefined> {
		const input = pane.input;
		// Only the Outline view takes the setting, the picker of the breadcrumbs always collapses
		const collapseByDefault = this._configurationService.getValue(OutlineConfigKeys.collapseItems, { resource: input?.resource }) === OutlineConfigCollapseItemsValues.Collapsed;
		return input instanceof CustomEditorInput && input.outline ? new CustomEditorOutlineModel(input.outline, input.resource, collapseByDefault, () => pane.group.focus()) : undefined;
	}
}
