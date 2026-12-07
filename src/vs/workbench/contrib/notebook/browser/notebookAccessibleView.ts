/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibleViewType, AccessibleContentProvider } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { getNotebookEditorFromEditorPane } from './notebookBrowser.js';
import { NOTEBOOK_CELL_LIST_FOCUSED } from '../common/notebookContextKeys.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { InputFocusedContext } from '../../../../platform/contextkey/common/contextkeys.js';
import { getAllOutputsText } from './viewModel/cellOutputTextHelper.js';

export class NotebookAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 100;
	readonly name = 'notebook';
	readonly type = AccessibleViewType.View;
	readonly when = ContextKeyExpr.and(NOTEBOOK_CELL_LIST_FOCUSED, InputFocusedContext.toNegated());
	getProvider(accessor: ServicesAccessor) {
		const editorService = accessor.get(IEditorService);
		return getAccessibleOutputProvider(editorService);
	}
}

export function getAccessibleOutputProvider(editorService: IEditorService) {
	const activePane = editorService.activeEditorPane;
	const notebookEditor = getNotebookEditorFromEditorPane(activePane);
	const notebookViewModel = notebookEditor?.getViewModel();
	const selections = notebookViewModel?.getSelections();
	const notebookDocument = notebookViewModel?.notebookDocument;

	if (!selections?.length || !notebookDocument || !notebookEditor?.textModel) {
		return;
	}

	const initialCellIndex = selections[0].start;
	const initialCell = notebookViewModel.viewCells[initialCellIndex];
	if (!initialCell) {
		return;
	}

	let currentCellHandle = initialCell.handle;
	let lastKnownCellIndex = initialCellIndex;
	let didNavigate = false;

	const resolveCurrentCellIndex = (): number => {
		const index = notebookViewModel.viewCells.findIndex(cell => cell.handle === currentCellHandle);
		if (index >= 0) {
			lastKnownCellIndex = index;
		}
		return index;
	};

	const formatCellOutput = (cellIndex: number): string | undefined => {
		const viewCell = notebookViewModel.viewCells[cellIndex];
		if (!viewCell) {
			return undefined;
		}
		const outputContent = getAllOutputsText(notebookDocument, viewCell);
		if (!outputContent) {
			return undefined;
		}
		const cellHeader = localize('notebook.accessibleView.cellOutputHeader', "Cell {0} of {1}", cellIndex + 1, notebookViewModel.viewCells.length);
		return `${cellHeader}\n${outputContent}`;
	};

	const initialContent = formatCellOutput(initialCellIndex);
	if (!initialContent) {
		return;
	}

	let lastContent = initialContent;

	const navigate = (step: 1 | -1): string | undefined => {
		const currentIndex = resolveCurrentCellIndex();
		const startIndex = currentIndex >= 0
			? currentIndex + step
			: step > 0
				? Math.max(0, lastKnownCellIndex)
				: Math.min(lastKnownCellIndex - 1, notebookViewModel.viewCells.length - 1);

		for (let i = startIndex; i >= 0 && i < notebookViewModel.viewCells.length; i += step) {
			const content = formatCellOutput(i);
			if (content) {
				currentCellHandle = notebookViewModel.viewCells[i].handle;
				lastKnownCellIndex = i;
				lastContent = content;
				didNavigate = true;
				return content;
			}
		}
		return undefined;
	};

	return new AccessibleContentProvider(
		AccessibleViewProviderId.Notebook,
		{ type: AccessibleViewType.View },
		() => {
			const cellIndex = resolveCurrentCellIndex();
			if (cellIndex >= 0) {
				const content = formatCellOutput(cellIndex);
				if (content) {
					lastContent = content;
					return content;
				}
			}
			return lastContent;
		},
		() => {
			if (notebookEditor.hasModel() && notebookEditor.getViewModel() === notebookViewModel) {
				const cellIndex = resolveCurrentCellIndex();
				if (didNavigate) {
					if (cellIndex >= 0) {
						const range = { start: cellIndex, end: cellIndex + 1 };
						notebookEditor.setFocus(range);
						notebookEditor.setSelections([range]);
						void notebookEditor.revealInView(notebookViewModel.viewCells[cellIndex]);
					}
				} else if (cellIndex === initialCellIndex) {
					notebookEditor.setFocus(selections[0]);
				} else if (cellIndex >= 0) {
					notebookEditor.setFocus({ start: cellIndex, end: cellIndex + 1 });
				}
			}
			notebookEditor.focus();
		},
		AccessibilityVerbositySettingId.Notebook,
		undefined,
		undefined,
		() => navigate(1),
		() => navigate(-1),
	);
}

