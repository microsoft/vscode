/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { groupBy } from '../../../../base/common/arrays.js';
import { CharCode } from '../../../../base/common/charCode.js';
import { dispose } from '../../../../base/common/lifecycle.js';
import { getLeadingWhitespace } from '../../../../base/common/strings.js';
import './snippetSession.css';
import { IActiveCodeEditor } from '../../../browser/editorBrowser.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { EditOperation, ISingleEditOperation } from '../../../common/core/editOperation.js';
import { IPosition } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { Selection, SelectionDirection } from '../../../common/core/selection.js';
import { TextChange } from '../../../common/core/textChange.js';
import { ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { IIdentifiedSingleEditOperation, IModelDecorationsChangeAccessor, ITextModel, TrackedRangeStickiness } from '../../../common/model.js';
import { ModelDecorationOptions } from '../../../common/model/textModel.js';
import { OvertypingCapturer } from '../../suggest/browser/suggestOvertypingCapturer.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { Choice, Marker, Placeholder, SnippetParser, Text, TextmateSnippet, Variable } from './snippetParser.js';
import { ClipboardBasedVariableResolver, CommentBasedVariableResolver, CompositeSnippetVariableResolver, ModelBasedVariableResolver, RandomBasedVariableResolver, SelectionBasedVariableResolver, TimeBasedVariableResolver, WorkspaceBasedVariableResolver } from './snippetVariables.js';
import { EditSources, TextModelEditSource } from '../../../common/textModelEditSource.js';

interface IUntransformedState {
	readonly text: string;
	/** What the transformation made of the text, used to detect edits by others */
	readonly transformedText: string;
	/** Offsets, relative to the start of the text, of all placeholders inside of it */
	readonly placeholders: Map<Placeholder, { readonly start: number; readonly end: number }>;
}

interface IEnclosedState {
	readonly text: string;
	readonly enclosingText: string;
	/** Offset relative to the start of the enclosing placeholder */
	readonly offset: number;
}

export class OneSnippet {

	private _placeholderDecorations?: Map<Placeholder, string>;
	private _placeholderGroups: Placeholder[][];
	/**
	 * Placeholders with a transformation into which a nested snippet has been merged. They
	 * aren't tabstops anymore but enclose those of the nested snippet. Outer ones come first.
	 * The value is defined while the transformation is applied and allows to revert it.
	 */
	private readonly _mergedTransformPlaceholders = new Map<Placeholder, IUntransformedState | undefined>();
	/**
	 * What placeholders with a merged snippet looked like when the active placeholder, which
	 * is around them, was entered. Used to detect that they have been overwritten.
	 */
	private readonly _enclosedMergedPlaceholders = new Map<Placeholder, IEnclosedState>();
	private _offset: number = -1;
	_placeholderGroupsIdx: number;
	_nestingLevel: number = 1;

	private static readonly _decor = {
		active: ModelDecorationOptions.register({ description: 'snippet-placeholder-1', stickiness: TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges, className: 'snippet-placeholder' }),
		inactive: ModelDecorationOptions.register({ description: 'snippet-placeholder-2', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, className: 'snippet-placeholder' }),
		// collapses, unlike the above, when its whole text is overwritten
		inactiveMerged: ModelDecorationOptions.register({ description: 'snippet-placeholder-5', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, className: 'snippet-placeholder', collapseOnReplaceEdit: true }),
		activeFinal: ModelDecorationOptions.register({ description: 'snippet-placeholder-3', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, className: 'finish-snippet-placeholder' }),
		inactiveFinal: ModelDecorationOptions.register({ description: 'snippet-placeholder-4', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, className: 'finish-snippet-placeholder' }),
	};

	constructor(
		private readonly _editor: IActiveCodeEditor,
		private readonly _snippet: TextmateSnippet,
		private readonly _snippetLineLeadingWhitespace: string
	) {
		this._placeholderGroups = this._computePlaceholderGroups();
		this._placeholderGroupsIdx = -1;
	}

	private _computePlaceholderGroups(): Placeholder[][] {
		const tabstops = this._snippet.placeholders.filter(placeholder => !this._mergedTransformPlaceholders.has(placeholder));
		return groupBy(tabstops, Placeholder.compareByIndex);
	}

	initialize(textChange: TextChange): void {
		this._offset = textChange.newPosition;
	}

	dispose(): void {
		if (this._placeholderDecorations) {
			this._editor.removeDecorations([...this._placeholderDecorations.values()]);
		}
		this._placeholderGroups.length = 0;
	}

	private _initDecorations(): void {

		if (this._offset === -1) {
			throw new Error(`Snippet not initialized!`);
		}

		if (this._placeholderDecorations) {
			// already initialized
			return;
		}

		this._placeholderDecorations = new Map<Placeholder, string>();
		const model = this._editor.getModel();

		this._editor.changeDecorations(accessor => {
			// create a decoration for each placeholder
			for (const placeholder of this._snippet.placeholders) {
				const placeholderOffset = this._snippet.offset(placeholder);
				const placeholderLen = this._snippet.fullLen(placeholder);
				const range = Range.fromPositions(
					model.getPositionAt(this._offset + placeholderOffset),
					model.getPositionAt(this._offset + placeholderOffset + placeholderLen)
				);
				const options = placeholder.isFinalTabstop ? OneSnippet._decor.inactiveFinal : OneSnippet._decor.inactive;
				const handle = accessor.addDecoration(range, options);
				this._placeholderDecorations!.set(placeholder, handle);
			}
		});
	}

	move(fwd: boolean | undefined): void {
		if (!this._editor.hasModel()) {
			return;
		}

		this._initDecorations();

		const model = this._editor.getModel();

		// Transform placeholder text if necessary
		if (this._placeholderGroupsIdx >= 0) {
			const operations: ISingleEditOperation[] = [];

			for (const placeholder of this._placeholderGroups[this._placeholderGroupsIdx]) {
				const operation = this._createTransformEdit(placeholder);
				if (operation) {
					operations.push(operation);
				}
			}
			if (operations.length > 0) {
				this._editor.executeEdits('snippet.placeholderTransform', operations);
			}

			if (fwd === true) {
				this._applyMergedTransforms();
			} else if (fwd === false) {
				this._revertMergedTransforms();
			}
		}

		let couldSkipThisPlaceholder = false;
		if (fwd === true && this._placeholderGroupsIdx < this._placeholderGroups.length - 1) {
			this._placeholderGroupsIdx += 1;
			couldSkipThisPlaceholder = true;

		} else if (fwd === false && this._placeholderGroupsIdx > 0) {
			this._placeholderGroupsIdx -= 1;
			couldSkipThisPlaceholder = true;

		} else {
			// the selection of the current placeholder might
			// not acurate any more -> simply restore it
		}

		model.changeDecorations(accessor => {

			const activePlaceholders = new Set<Placeholder>();

			// change stickiness to always grow when typing at its edges
			// because these decorations represent the currently active
			// tabstop.
			// Special case #1: reaching the final tabstop
			// Special case #2: placeholders enclosing active placeholders
			for (const placeholder of this._placeholderGroups[this._placeholderGroupsIdx]) {
				const id = this._placeholderDecorations!.get(placeholder);
				const range = id ? model.getDecorationRange(id) : null;

				// consider to skip this placeholder index when the decoration
				// range is empty but when the placeholder wasn't. that's a strong
				// hint that the placeholder has been deleted. (all placeholder must match this)
				couldSkipThisPlaceholder = couldSkipThisPlaceholder && this._hasPlaceholderBeenCollapsed(placeholder);

				if (!id || !range) {
					continue;
				}
				accessor.changeDecorationOptions(id, placeholder.isFinalTabstop ? OneSnippet._decor.activeFinal : OneSnippet._decor.active);
				activePlaceholders.add(placeholder);

				for (const enclosingPlaceholder of this._snippet.enclosingPlaceholders(placeholder)) {
					const id = this._placeholderDecorations!.get(enclosingPlaceholder);
					if (id) {
						accessor.changeDecorationOptions(id, enclosingPlaceholder.isFinalTabstop ? OneSnippet._decor.activeFinal : OneSnippet._decor.active);
						activePlaceholders.add(enclosingPlaceholder);
					}
				}
			}

			// change stickness to never grow when typing at its edges
			// so that in-active tabstops never grow
			for (const [placeholder, id] of this._placeholderDecorations!) {
				if (!activePlaceholders.has(placeholder)) {
					accessor.changeDecorationOptions(id, this._getInactiveDecorationOptions(placeholder));
				}
			}
		});

		if (couldSkipThisPlaceholder) {
			this.move(fwd);
			return;
		}

		this._enclosedMergedPlaceholders.clear();
		for (const placeholder of this._mergedTransformPlaceholders.keys()) {
			const state = this._getEnclosedState(placeholder);
			if (state) {
				this._enclosedMergedPlaceholders.set(placeholder, state);
			}
		}
	}

	private _getInactiveDecorationOptions(placeholder: Placeholder): ModelDecorationOptions {
		if (this._mergedTransformPlaceholders.has(placeholder)) {
			return OneSnippet._decor.inactiveMerged;
		}
		return placeholder.isFinalTabstop ? OneSnippet._decor.inactiveFinal : OneSnippet._decor.inactive;
	}

	private _createTransformEdit(placeholder: Placeholder): ISingleEditOperation | undefined {
		const model = this._editor.getModel();
		const id = this._placeholderDecorations!.get(placeholder);
		const range = id ? model?.getDecorationRange(id) : null;
		if (!model || !placeholder.transform || !range) {
			return undefined;
		}
		const transformedValueLines = placeholder.transform.resolve(model.getValueInRange(range)).split(/\r\n|\r|\n/);
		// fix indentation for transformed lines
		for (let i = 1; i < transformedValueLines.length; i++) {
			transformedValueLines[i] = model.normalizeIndentation(this._snippetLineLeadingWhitespace + transformedValueLines[i]);
		}
		return EditOperation.replace(range, transformedValueLines.join(model.getEOL()));
	}

	/**
	 * Apply the transformations of placeholders that a nested snippet was merged into, once
	 * the last tabstop inside of them is being left.
	 */
	private _applyMergedTransforms(): void {
		if (this._mergedTransformPlaceholders.size === 0 || this.isAtLastPlaceholder) {
			return;
		}

		const pending = this._enclosingPlaceholders(this._placeholderGroups.slice(this._placeholderGroupsIdx + 1).flat());

		// inner placeholders first because the outer transformations work on their result
		for (const [placeholder, untransformed] of [...this._mergedTransformPlaceholders].reverse()) {
			if (untransformed || pending.has(placeholder)) {
				continue;
			}
			const operation = this._createTransformEdit(placeholder);
			if (operation) {
				const state = this._captureUntransformedState(placeholder, Range.lift(operation.range));
				this._replaceMergedPlaceholder(placeholder, operation);
				this._mergedTransformPlaceholders.set(placeholder, { ...state, transformedText: this._getPlaceholderText(placeholder) });
			}
		}
	}

	/**
	 * Undo what `_applyMergedTransforms` did when moving back to a tabstop inside of a
	 * transformed placeholder, so that all occurrences of the tabstop can be edited again.
	 * Text that has been changed since is dropped from the snippet before getting here, see
	 * `getObsoleteMergedTransforms`.
	 */
	private _revertMergedTransforms(): void {
		if (this._mergedTransformPlaceholders.size === 0 || this.isAtFirstPlaceholder) {
			return;
		}

		const model = this._editor.getModel()!;
		const entered = this._enclosingPlaceholders(this._placeholderGroups[this._placeholderGroupsIdx - 1]);

		// outer placeholders first, the reverse order of how they have been applied
		for (const [placeholder, untransformed] of [...this._mergedTransformPlaceholders]) {
			if (!untransformed || !entered.has(placeholder)) {
				continue;
			}
			const range = model.getDecorationRange(this._placeholderDecorations!.get(placeholder)!);
			if (!range) {
				continue;
			}
			const offset = model.getOffsetAt(range.getStartPosition());
			this._replaceMergedPlaceholder(placeholder, EditOperation.replace(range, untransformed.text));
			this._editor.changeDecorations(accessor => {
				for (const [nested, { start, end }] of untransformed.placeholders) {
					accessor.changeDecoration(
						this._placeholderDecorations!.get(nested)!,
						Range.fromPositions(model.getPositionAt(offset + start), model.getPositionAt(offset + end))
					);
				}
			});
			this._mergedTransformPlaceholders.set(placeholder, undefined);
		}
	}

	/**
	 * Placeholders with a merged snippet that must not be transformed, or reverted, anymore:
	 * their transformed text has been changed since, e.g. by a formatter or undo, or they
	 * have been overwritten together with the active placeholder around them.
	 * They are identified by their position because that is the same for all cursors.
	 */
	getObsoleteMergedTransforms(): number[] {
		const result: number[] = [];
		const entries = [...this._mergedTransformPlaceholders];
		for (let i = 0; i < entries.length; i++) {
			const [placeholder, untransformed] = entries[i];
			if (this._snippet.enclosingPlaceholders(placeholder).some(enclosing => this._mergedTransformPlaceholders.get(enclosing))) {
				// the transformation of an enclosing placeholder has replaced the text of this one
				continue;
			}
			const isEdited = untransformed && this._getPlaceholderText(placeholder) !== untransformed.transformedText;
			if (isEdited || this._isOverwritten(placeholder)) {
				result.push(i);
			}
		}
		return result;
	}

	private _isOverwritten(placeholder: Placeholder): boolean {
		const before = this._enclosedMergedPlaceholders.get(placeholder);
		const now = this._getEnclosedState(placeholder);
		if (!before || !now || now.text) {
			return false;
		}
		// The text can be empty without having been overwritten, e.g. when that's the
		// result of the transformation. Then nothing around it must have changed.
		return Boolean(before.text) || before.enclosingText !== now.enclosingText || before.offset !== now.offset;
	}

	private _getEnclosedState(placeholder: Placeholder): IEnclosedState | undefined {
		const model = this._editor.getModel();
		const enclosing = this._snippet.enclosingPlaceholders(placeholder).find(candidate => this._placeholderGroups[this._placeholderGroupsIdx]?.includes(candidate));
		const range = this._getPlaceholderRange(placeholder);
		const enclosingRange = enclosing && this._getPlaceholderRange(enclosing);
		if (!model || !range || !enclosingRange) {
			return undefined;
		}
		return {
			text: model.getValueInRange(range),
			enclosingText: model.getValueInRange(enclosingRange),
			offset: model.getOffsetAt(range.getStartPosition()) - model.getOffsetAt(enclosingRange.getStartPosition())
		};
	}

	/**
	 * Keep the current text of the placeholders but remove them, and all tabstops inside of
	 * them, from the snippet.
	 */
	dropMergedTransforms(indices: Set<number>): void {
		for (const placeholder of [...this._mergedTransformPlaceholders.keys()].filter((_, i) => indices.has(i))) {
			this._snippet.replace(placeholder, [new Text(this._getPlaceholderText(placeholder))]);
		}
		this._editor.changeDecorations(accessor => this._forgetDetachedPlaceholders(accessor));

		// stay at the current tabstop, or at the one before when it is gone
		const remaining = new Set(this._snippet.placeholders);
		const remainingGroups = this._placeholderGroups.slice(0, this._placeholderGroupsIdx + 1).filter(group => group.some(placeholder => remaining.has(placeholder)));
		this._placeholderGroupsIdx = Math.max(0, remainingGroups.length - 1);
		this._placeholderGroups = this._computePlaceholderGroups();
	}

	private _forgetDetachedPlaceholders(accessor: IModelDecorationsChangeAccessor): void {
		const attached = new Set(this._snippet.placeholders);
		for (const [placeholder, id] of this._placeholderDecorations!) {
			if (!attached.has(placeholder)) {
				accessor.removeDecoration(id);
				this._placeholderDecorations!.delete(placeholder);
				this._mergedTransformPlaceholders.delete(placeholder);
			}
		}
	}

	private _getPlaceholderRange(placeholder: Placeholder): Range | null {
		const id = this._placeholderDecorations?.get(placeholder);
		return id ? this._editor.getModel()?.getDecorationRange(id) ?? null : null;
	}

	private _getPlaceholderText(placeholder: Placeholder): string {
		const range = this._getPlaceholderRange(placeholder);
		return range ? this._editor.getModel()!.getValueInRange(range) : '';
	}

	private _enclosingPlaceholders(placeholders: Placeholder[]): Set<Placeholder> {
		return new Set(placeholders.flatMap(placeholder => this._snippet.enclosingPlaceholders(placeholder)));
	}

	private _captureUntransformedState(placeholder: Placeholder, range: Range): Omit<IUntransformedState, 'transformedText'> {
		const model = this._editor.getModel()!;
		const offset = model.getOffsetAt(range.getStartPosition());
		const placeholders: IUntransformedState['placeholders'] = new Map();
		for (const [candidate, id] of this._placeholderDecorations!) {
			const candidateRange = model.getDecorationRange(id);
			if (candidateRange && this._snippet.enclosingPlaceholders(candidate).includes(placeholder)) {
				placeholders.set(candidate, {
					start: model.getOffsetAt(candidateRange.getStartPosition()) - offset,
					end: model.getOffsetAt(candidateRange.getEndPosition()) - offset
				});
			}
		}
		return { text: model.getValueInRange(range), placeholders };
	}

	private _replaceMergedPlaceholder(placeholder: Placeholder, operation: ISingleEditOperation): void {
		// Only the placeholder and those around it must grow with the new text, not
		// others that touch it. `move` updates the decorations for the new tabstop.
		const growing = new Set([placeholder, ...this._snippet.enclosingPlaceholders(placeholder)]);
		this._editor.changeDecorations(accessor => {
			for (const [candidate, id] of this._placeholderDecorations!) {
				accessor.changeDecorationOptions(id, growing.has(candidate) ? OneSnippet._decor.active : this._getInactiveDecorationOptions(candidate));
			}
		});
		this._editor.executeEdits('snippet.placeholderTransform', [operation]);
	}

	private _hasPlaceholderBeenCollapsed(placeholder: Placeholder): boolean {
		// A placeholder is empty when it wasn't empty when authored but
		// when its tracking decoration is empty. This also applies to all
		// potential parent placeholders
		const model = this._editor.getModel();
		let marker: Marker | undefined = placeholder;
		while (marker) {
			if (marker instanceof Placeholder) {
				const id = this._placeholderDecorations!.get(marker);
				const range = id ? model.getDecorationRange(id) : null;
				if ((!range || range.isEmpty()) && marker.toString().length > 0) {
					return true;
				}
			}
			marker = marker.parent;
		}
		return false;
	}

	get isAtFirstPlaceholder() {
		return this._placeholderGroupsIdx <= 0 || this._placeholderGroups.length === 0;
	}

	get isAtLastPlaceholder() {
		return this._placeholderGroupsIdx === this._placeholderGroups.length - 1;
	}

	get hasPlaceholder() {
		return this._snippet.placeholders.length > 0;
	}

	/**
	 * A snippet is trivial when it has no placeholder or only a final placeholder at
	 * its very end
	 */
	get isTrivialSnippet(): boolean {
		if (this._snippet.placeholders.length === 0) {
			return true;
		}
		if (this._snippet.placeholders.length === 1) {
			const [placeholder] = this._snippet.placeholders;
			if (placeholder.isFinalTabstop) {
				if (this._snippet.rightMostDescendant === placeholder) {
					return true;
				}
			}
		}
		return false;
	}

	computePossibleSelections() {
		const result = new Map<number, Range[]>();
		for (const placeholdersWithEqualIndex of this._placeholderGroups) {
			let ranges: Range[] | undefined;

			for (const placeholder of placeholdersWithEqualIndex) {
				if (placeholder.isFinalTabstop) {
					// ignore those
					break;
				}

				if (!ranges) {
					ranges = [];
					result.set(placeholder.index, ranges);
				}

				const id = this._placeholderDecorations!.get(placeholder)!;
				const range = this._editor.getModel().getDecorationRange(id);
				if (!range) {
					// one of the placeholder lost its decoration and
					// therefore we bail out and pretend the placeholder
					// (with its mirrors) doesn't exist anymore.
					result.delete(placeholder.index);
					break;
				}

				ranges.push(range);
			}
		}
		return result;
	}

	get activeChoice(): { choice: Choice; range: Range } | undefined {
		if (!this._placeholderDecorations) {
			return undefined;
		}
		const placeholder = this._placeholderGroups[this._placeholderGroupsIdx][0];
		if (!placeholder?.choice) {
			return undefined;
		}
		const id = this._placeholderDecorations.get(placeholder);
		if (!id) {
			return undefined;
		}
		const range = this._editor.getModel().getDecorationRange(id);
		if (!range) {
			return undefined;
		}
		return { range, choice: placeholder.choice };
	}

	get hasChoice(): boolean {
		let result = false;
		this._snippet.walk(marker => {
			result = marker instanceof Choice;
			return !result;
		});
		return result;
	}

	get activeSelections(): Selection[] {
		const model = this._editor.getModel();
		if (!model || !this._placeholderDecorations) {
			return [];
		}
		const result: Selection[] = [];
		for (const placeholder of this._placeholderGroups[this._placeholderGroupsIdx]) {
			const id = this._placeholderDecorations.get(placeholder);
			const range = id ? model.getDecorationRange(id) : null;
			if (range) {
				result.push(Selection.fromRange(range, SelectionDirection.LTR));
			}
		}
		return result;
	}

	get activePlaceholderCount(): number {
		return this._placeholderGroupsIdx < 0 ? 0 : this._placeholderGroups[this._placeholderGroupsIdx].length;
	}

	merge(others: OneSnippet[]): void {

		const model = this._editor.getModel();
		this._nestingLevel *= 10;

		this._editor.changeDecorations(accessor => {

			// For each active placeholder take one snippet and merge it
			// in that the placeholder (can be many for `$1foo$1foo`). Because
			// everything is sorted by editor selection we can simply remove
			// elements from the beginning of the array
			for (const placeholder of this._placeholderGroups[this._placeholderGroupsIdx]) {
				const nested = others.shift()!;
				console.assert(nested._offset !== -1);
				console.assert(!nested._placeholderDecorations);

				// Massage placeholder-indicies of the nested snippet to be
				// sorted right after the insertion point. This ensures we move
				// through the placeholders in the correct order
				const indexLastPlaceholder = nested._snippet.placeholderInfo.last!.index;

				for (const nestedPlaceholder of nested._snippet.placeholderInfo.all) {
					if (nestedPlaceholder.isFinalTabstop) {
						nestedPlaceholder.index = placeholder.index + ((indexLastPlaceholder + 1) / this._nestingLevel);
					} else {
						nestedPlaceholder.index = placeholder.index + (nestedPlaceholder.index / this._nestingLevel);
					}
				}

				// Remove the placeholder at which position are inserting
				// the snippet and also remove its decoration.
				const id = this._placeholderDecorations!.get(placeholder)!;
				this._placeholderDecorations!.delete(placeholder);
				if (placeholder.transform) {
					// Keep the transformation, and the decoration, around the nested
					// snippet so that it can be applied when leaving its last tabstop
					const enclosing = new Placeholder(placeholder.index);
					enclosing.transform = placeholder.transform;
					nested._snippet.children.forEach(child => enclosing.appendChild(child));
					this._snippet.replace(placeholder, [enclosing]);
					this._mergedTransformPlaceholders.set(enclosing, undefined);
					this._placeholderDecorations!.set(enclosing, id);
				} else {
					this._snippet.replace(placeholder, nested._snippet.children);
					accessor.removeDecoration(id);
				}

				// For each *new* placeholder we create decoration to monitor
				// how and if it grows/shrinks.
				for (const placeholder of nested._snippet.placeholders) {
					const placeholderOffset = nested._snippet.offset(placeholder);
					const placeholderLen = nested._snippet.fullLen(placeholder);
					const range = Range.fromPositions(
						model.getPositionAt(nested._offset + placeholderOffset),
						model.getPositionAt(nested._offset + placeholderOffset + placeholderLen)
					);
					const handle = accessor.addDecoration(range, OneSnippet._decor.inactive);
					this._placeholderDecorations!.set(placeholder, handle);
				}
			}

			// Placeholders inside of those that have been replaced are gone, too
			this._forgetDetachedPlaceholders(accessor);

			// Renormalize fractional placeholder indicies back to small integers.
			// Without this, deeply nested merges (~16+ levels) lose floating-point
			// precision so distinct placeholders collapse onto the same index and
			// produce phantom cursors. #279349
			this._renormalizePlaceholderIndices();

			// Last, re-create the placeholder groups by sorting placeholders by their index.
			this._placeholderGroups = this._computePlaceholderGroups();
		});
	}

	private _renormalizePlaceholderIndices(): void {
		const placeholders = this._snippet.placeholders;
		const uniqueIndices = new Set<number>();
		for (const placeholder of placeholders) {
			if (!placeholder.isFinalTabstop) {
				uniqueIndices.add(placeholder.index);
			}
		}
		const sorted = [...uniqueIndices].sort((a, b) => a - b);
		const remap = new Map<number, number>();
		for (let i = 0; i < sorted.length; i++) {
			remap.set(sorted[i], i + 1);
		}
		for (const placeholder of placeholders) {
			if (!placeholder.isFinalTabstop) {
				placeholder.index = remap.get(placeholder.index)!;
			}
		}
		this._nestingLevel = 1;
	}

	getEnclosingRange(): Range | undefined {
		let result: Range | undefined;
		const model = this._editor.getModel();
		for (const decorationId of this._placeholderDecorations!.values()) {
			const placeholderRange = model.getDecorationRange(decorationId) ?? undefined;
			if (!result) {
				result = placeholderRange;
			} else {
				result = result.plusRange(placeholderRange!);
			}
		}
		return result;
	}
}

export interface ISnippetSessionInsertOptions {
	overwriteBefore: number;
	overwriteAfter: number;
	adjustWhitespace: boolean;
	clipboardText: string | undefined;
	overtypingCapturer: OvertypingCapturer | undefined;
}

const _defaultOptions: ISnippetSessionInsertOptions = {
	overwriteBefore: 0,
	overwriteAfter: 0,
	adjustWhitespace: true,
	clipboardText: undefined,
	overtypingCapturer: undefined
};

export interface ISnippetEdit {
	range: Range;
	template: string;
	keepWhitespace?: boolean;
}

export class SnippetSession {

	static adjustWhitespace(model: ITextModel, position: IPosition, adjustIndentation: boolean, snippet: TextmateSnippet, filter?: Set<Marker>): string {
		const line = model.getLineContent(position.lineNumber);
		const lineLeadingWhitespace = getLeadingWhitespace(line, 0, position.column - 1);

		// the snippet as inserted
		let snippetTextString: string | undefined;

		snippet.walk(marker => {
			// all text elements that are not inside choice
			if (!(marker instanceof Text) || marker.parent instanceof Choice) {
				return true;
			}

			// check with filter (iff provided)
			if (filter && !filter.has(marker)) {
				return true;
			}

			const lines = marker.value.split(/\r\n|\r|\n/);

			if (adjustIndentation) {
				// adjust indentation of snippet test
				// -the snippet-start doesn't get extra-indented (lineLeadingWhitespace), only normalized
				// -all N+1 lines get extra-indented and normalized
				// -the text start get extra-indented and normalized when following a linebreak
				const offset = snippet.offset(marker);
				if (offset === 0) {
					// snippet start
					lines[0] = model.normalizeIndentation(lines[0]);

				} else {
					// check if text start is after a linebreak
					snippetTextString = snippetTextString ?? snippet.toString();
					const prevChar = snippetTextString.charCodeAt(offset - 1);
					if (prevChar === CharCode.LineFeed || prevChar === CharCode.CarriageReturn) {
						lines[0] = model.normalizeIndentation(lineLeadingWhitespace + lines[0]);
					}
				}
				for (let i = 1; i < lines.length; i++) {
					lines[i] = model.normalizeIndentation(lineLeadingWhitespace + lines[i]);
				}
			}

			const newValue = lines.join(model.getEOL());
			if (newValue !== marker.value) {
				marker.parent.replace(marker, [new Text(newValue)]);
				snippetTextString = undefined;
			}
			return true;
		});

		return lineLeadingWhitespace;
	}

	static adjustSelection(model: ITextModel, selection: Selection, overwriteBefore: number, overwriteAfter: number): Selection {
		if (overwriteBefore !== 0 || overwriteAfter !== 0) {
			// overwrite[Before|After] is compute using the position, not the whole
			// selection. therefore we adjust the selection around that position
			const { positionLineNumber, positionColumn } = selection;
			const positionColumnBefore = positionColumn - overwriteBefore;
			const positionColumnAfter = positionColumn + overwriteAfter;

			const range = model.validateRange({
				startLineNumber: positionLineNumber,
				startColumn: positionColumnBefore,
				endLineNumber: positionLineNumber,
				endColumn: positionColumnAfter
			});

			selection = Selection.createWithDirection(
				range.startLineNumber, range.startColumn,
				range.endLineNumber, range.endColumn,
				selection.getDirection()
			);
		}
		return selection;
	}

	static createEditsAndSnippetsFromSelections(editor: IActiveCodeEditor, template: string, overwriteBefore: number, overwriteAfter: number, enforceFinalTabstop: boolean, adjustWhitespace: boolean, clipboardText: string | undefined, overtypingCapturer: OvertypingCapturer | undefined, languageConfigurationService: ILanguageConfigurationService): { edits: IIdentifiedSingleEditOperation[]; snippets: OneSnippet[] } {
		const edits: IIdentifiedSingleEditOperation[] = [];
		const snippets: OneSnippet[] = [];

		if (!editor.hasModel()) {
			return { edits, snippets };
		}
		const model = editor.getModel();

		const workspaceService = editor.invokeWithinContext(accessor => accessor.get(IWorkspaceContextService));
		const modelBasedVariableResolver = editor.invokeWithinContext(accessor => new ModelBasedVariableResolver(accessor.get(ILabelService), model));
		const readClipboardText = () => clipboardText;

		// know what text the overwrite[Before|After] extensions
		// of the primary cursor have selected because only when
		// secondary selections extend to the same text we can grow them
		const firstBeforeText = model.getValueInRange(SnippetSession.adjustSelection(model, editor.getSelection(), overwriteBefore, 0));
		const firstAfterText = model.getValueInRange(SnippetSession.adjustSelection(model, editor.getSelection(), 0, overwriteAfter));

		// remember the first non-whitespace column to decide if
		// `keepWhitespace` should be overruled for secondary selections
		const firstLineFirstNonWhitespace = model.getLineFirstNonWhitespaceColumn(editor.getSelection().positionLineNumber);

		// sort selections by their start position but remeber
		// the original index. that allows you to create correct
		// offset-based selection logic without changing the
		// primary selection
		const indexedSelections = editor.getSelections()
			.map((selection, idx) => ({ selection, idx }))
			.sort((a, b) => Range.compareRangesUsingStarts(a.selection, b.selection));

		for (const { selection, idx } of indexedSelections) {

			// extend selection with the `overwriteBefore` and `overwriteAfter` and then
			// compare if this matches the extensions of the primary selection
			let extensionBefore = SnippetSession.adjustSelection(model, selection, overwriteBefore, 0);
			let extensionAfter = SnippetSession.adjustSelection(model, selection, 0, overwriteAfter);
			if (firstBeforeText !== model.getValueInRange(extensionBefore)) {
				extensionBefore = selection;
			}
			if (firstAfterText !== model.getValueInRange(extensionAfter)) {
				extensionAfter = selection;
			}

			// merge the before and after selection into one
			const snippetSelection = selection
				.setStartPosition(extensionBefore.startLineNumber, extensionBefore.startColumn)
				.setEndPosition(extensionAfter.endLineNumber, extensionAfter.endColumn);

			const snippet = new SnippetParser().parse(template, true, enforceFinalTabstop);

			// adjust the template string to match the indentation and
			// whitespace rules of this insert location (can be different for each cursor)
			// happens when being asked for (default) or when this is a secondary
			// cursor and the leading whitespace is different
			const start = snippetSelection.getStartPosition();
			const snippetLineLeadingWhitespace = SnippetSession.adjustWhitespace(
				model, start,
				adjustWhitespace || (idx > 0 && firstLineFirstNonWhitespace !== model.getLineFirstNonWhitespaceColumn(selection.positionLineNumber)),
				snippet,
			);

			snippet.resolveVariables(new CompositeSnippetVariableResolver([
				modelBasedVariableResolver,
				new ClipboardBasedVariableResolver(readClipboardText, idx, indexedSelections.length, editor.getOption(EditorOption.multiCursorPaste) === 'spread'),
				new SelectionBasedVariableResolver(model, selection, idx, overtypingCapturer),
				new CommentBasedVariableResolver(model, selection, languageConfigurationService),
				new TimeBasedVariableResolver,
				new WorkspaceBasedVariableResolver(workspaceService),
				new RandomBasedVariableResolver,
			]));

			// store snippets with the index of their originating selection.
			// that ensures the primary cursor stays primary despite not being
			// the one with lowest start position
			edits[idx] = EditOperation.replace(snippetSelection, snippet.toString());
			edits[idx].identifier = { major: idx, minor: 0 }; // mark the edit so only our undo edits will be used to generate end cursors
			edits[idx]._isTracked = true;
			snippets[idx] = new OneSnippet(editor, snippet, snippetLineLeadingWhitespace);
		}

		return { edits, snippets };
	}

	static createEditsAndSnippetsFromEdits(editor: IActiveCodeEditor, snippetEdits: ISnippetEdit[], enforceFinalTabstop: boolean, adjustWhitespace: boolean, clipboardText: string | undefined, overtypingCapturer: OvertypingCapturer | undefined, languageConfigurationService: ILanguageConfigurationService): { edits: IIdentifiedSingleEditOperation[]; snippets: OneSnippet[] } {

		if (!editor.hasModel() || snippetEdits.length === 0) {
			return { edits: [], snippets: [] };
		}

		const edits: IIdentifiedSingleEditOperation[] = [];
		const model = editor.getModel();

		const parser = new SnippetParser();
		const snippet = new TextmateSnippet();

		const modelBasedVariableResolver = editor.invokeWithinContext(accessor => new ModelBasedVariableResolver(accessor.get(ILabelService), model));
		const timeBasedVariableResolver = new TimeBasedVariableResolver;
		const workspaceBasedVariableResolver = new WorkspaceBasedVariableResolver(editor.invokeWithinContext(accessor => accessor.get(IWorkspaceContextService)));
		const randomBasedVariableResolver = new RandomBasedVariableResolver;
		const readClipboardText = () => clipboardText;
		const clipboardSpread = editor.getOption(EditorOption.multiCursorPaste) === 'spread';

		// keep caller's original index so $CURSOR_INDEX/$CURSOR_NUMBER reflect input order, not range-sorted order
		const indexedSnippetEdits = snippetEdits
			.map((edit, idx) => ({ edit, idx }))
			.sort((a, b) => Range.compareRangesUsingStarts(a.edit.range, b.edit.range));

		let offset = 0;
		for (let i = 0; i < indexedSnippetEdits.length; i++) {
			const { edit: { range, template, keepWhitespace }, idx } = indexedSnippetEdits[i];

			// gaps between snippet edits are appended as text nodes. this
			// ensures placeholder-offsets are later correct
			if (i > 0) {
				const lastRange = indexedSnippetEdits[i - 1].edit.range;
				const textRange = Range.fromPositions(lastRange.getEndPosition(), range.getStartPosition());
				const textNode = new Text(model.getValueInRange(textRange));
				snippet.appendChild(textNode);
				offset += textNode.value.length;
			}

			// snapshot already-resolved variables so this edit's resolver only touches
			// (a) variables in the newly parsed fragment and (b) clones backfilled by
			// parseFragment into earlier placeholders sharing the same index (#206121)
			const preExistingVariables = new Set<Variable>();
			snippet.walk(marker => {
				if (marker instanceof Variable) {
					preExistingVariables.add(marker);
				}
				return true;
			});

			const newNodes = parser.parseFragment(template, snippet);
			SnippetSession.adjustWhitespace(model, range.getStartPosition(), keepWhitespace !== undefined ? !keepWhitespace : adjustWhitespace, snippet, new Set(newNodes));

			const editSelection = Selection.fromRange(range, SelectionDirection.LTR);
			const editResolver = new CompositeSnippetVariableResolver([
				modelBasedVariableResolver,
				new ClipboardBasedVariableResolver(readClipboardText, idx, indexedSnippetEdits.length, clipboardSpread),
				new SelectionBasedVariableResolver(model, editSelection, idx, overtypingCapturer),
				new CommentBasedVariableResolver(model, editSelection, languageConfigurationService),
				timeBasedVariableResolver,
				workspaceBasedVariableResolver,
				randomBasedVariableResolver,
			]);

			snippet.walk(marker => {
				if (marker instanceof Variable && !preExistingVariables.has(marker)) {
					marker.resolve(editResolver);
				}
				return true;
			});

			const snippetText = snippet.toString();
			const snippetFragmentText = snippetText.slice(offset);
			offset = snippetText.length;

			// make edit
			const edit: IIdentifiedSingleEditOperation = EditOperation.replace(range, snippetFragmentText);
			edit.identifier = { major: i, minor: 0 }; // mark the edit so only our undo edits will be used to generate end cursors
			edit._isTracked = true;
			edits.push(edit);
		}

		//
		parser.ensureFinalTabstop(snippet, enforceFinalTabstop, true);

		return {
			edits,
			snippets: [new OneSnippet(editor, snippet, '')]
		};
	}

	private readonly _templateMerges: [number, number, string | ISnippetEdit[]][] = [];
	private _snippets: OneSnippet[] = [];

	constructor(
		private readonly _editor: IActiveCodeEditor,
		private readonly _template: string | ISnippetEdit[],
		private readonly _options: ISnippetSessionInsertOptions = _defaultOptions,
		@ILanguageConfigurationService private readonly _languageConfigurationService: ILanguageConfigurationService
	) { }

	dispose(): void {
		dispose(this._snippets);
	}

	_logInfo(): string {
		return `template="${this._template}", merged_templates="${this._templateMerges.join(' -> ')}"`;
	}

	insert(editReason?: TextModelEditSource): void {
		if (!this._editor.hasModel()) {
			return;
		}

		// make insert edit and start with first selections
		const { edits, snippets } = typeof this._template === 'string'
			? SnippetSession.createEditsAndSnippetsFromSelections(this._editor, this._template, this._options.overwriteBefore, this._options.overwriteAfter, false, this._options.adjustWhitespace, this._options.clipboardText, this._options.overtypingCapturer, this._languageConfigurationService)
			: SnippetSession.createEditsAndSnippetsFromEdits(this._editor, this._template, false, this._options.adjustWhitespace, this._options.clipboardText, this._options.overtypingCapturer, this._languageConfigurationService);

		this._snippets = snippets;

		this._editor.executeEdits(editReason ?? EditSources.snippet(), edits, _undoEdits => {
			// Sometimes, the text buffer will remove automatic whitespace when doing any edits,
			// so we need to look only at the undo edits relevant for us.
			// Our edits have an identifier set so that's how we can distinguish them
			const undoEdits = _undoEdits.filter(edit => !!edit.identifier);
			for (let idx = 0; idx < snippets.length; idx++) {
				snippets[idx].initialize(undoEdits[idx].textChange);
			}

			if (this._snippets[0].hasPlaceholder) {
				return this._move(true);
			} else {
				return undoEdits
					.map(edit => Selection.fromPositions(edit.range.getEndPosition()));
			}
		});
		this._editor.revealRange(this._editor.getSelections()[0]);
	}

	merge(template: string, options: ISnippetSessionInsertOptions = _defaultOptions): void {
		if (!this._editor.hasModel()) {
			return;
		}
		this._templateMerges.push([this._snippets[0]._nestingLevel, this._snippets[0]._placeholderGroupsIdx, template]);
		const { edits, snippets } = SnippetSession.createEditsAndSnippetsFromSelections(this._editor, template, options.overwriteBefore, options.overwriteAfter, true, options.adjustWhitespace, options.clipboardText, options.overtypingCapturer, this._languageConfigurationService);

		this._editor.executeEdits('snippet', edits, _undoEdits => {
			// Sometimes, the text buffer will remove automatic whitespace when doing any edits,
			// so we need to look only at the undo edits relevant for us.
			// Our edits have an identifier set so that's how we can distinguish them
			const undoEdits = _undoEdits.filter(edit => !!edit.identifier);
			for (let idx = 0; idx < snippets.length; idx++) {
				snippets[idx].initialize(undoEdits[idx].textChange);
			}

			// Trivial snippets have no placeholder or are just the final placeholder. That means they
			// are just text insertions and we don't need to merge the nested snippet into the existing
			// snippet
			const isTrivialSnippet = snippets[0].isTrivialSnippet;
			// Only merge when each active placeholder occurrence has a matching nested snippet.
			// Cursor normalization or external selection changes can collapse selections, leaving
			// fewer nested snippets than placeholder occurrences and previously crashing the merge.
			const canMergeSnippets = snippets.length === this._snippets.reduce((count, snippet) => count + snippet.activePlaceholderCount, 0);
			if (!isTrivialSnippet && canMergeSnippets) {
				for (const snippet of this._snippets) {
					snippet.merge(snippets);
				}
				console.assert(snippets.length === 0);
			}

			if (this._snippets[0].hasPlaceholder && !isTrivialSnippet && canMergeSnippets) {
				return this._move(undefined);
			} else {
				return undoEdits.map(edit => Selection.fromPositions(edit.range.getEndPosition()));
			}
		});
	}

	next(): void {
		const newSelections = this._move(true);
		if (newSelections.length > 0) {
			this._editor.setSelections(newSelections);
			this._editor.revealPositionInCenterIfOutsideViewport(newSelections[0].getPosition());
		}
	}

	prev(): void {
		const newSelections = this._move(false);
		if (newSelections.length > 0) {
			this._editor.setSelections(newSelections);
			this._editor.revealPositionInCenterIfOutsideViewport(newSelections[0].getPosition());
		}
	}

	private _move(fwd: boolean | undefined): Selection[] {
		if (fwd !== undefined) {
			// Drop for all cursors, even when only one was edited, so that all of them
			// continue to have the same tabstops
			const obsolete = new Set(this._snippets.flatMap(snippet => snippet.getObsoleteMergedTransforms()));
			if (obsolete.size > 0) {
				this._snippets.forEach(snippet => snippet.dropMergedTransforms(obsolete));
			}
		}

		for (const snippet of this._snippets) {
			snippet.move(fwd);
		}
		// Ask for the selections after all snippets have moved because the transformations
		// of one snippet can shift the placeholders of another one
		return this._snippets.flatMap(snippet => snippet.activeSelections);
	}

	get isAtFirstPlaceholder() {
		return this._snippets[0].isAtFirstPlaceholder;
	}

	get isAtLastPlaceholder() {
		return this._snippets[0].isAtLastPlaceholder;
	}

	get hasPlaceholder() {
		return this._snippets[0].hasPlaceholder;
	}

	get hasChoice(): boolean {
		return this._snippets[0].hasChoice;
	}

	get activeChoice(): { choice: Choice; range: Range } | undefined {
		return this._snippets[0].activeChoice;
	}

	isSelectionWithinPlaceholders(): boolean {

		if (!this.hasPlaceholder) {
			return false;
		}

		const selections = this._editor.getSelections();
		if (selections.length < this._snippets.length) {
			// this means we started snippet mode with N
			// selections and have M (N > M) selections.
			// So one snippet is without selection -> cancel
			return false;
		}

		const allPossibleSelections = new Map<number, Range[]>();
		for (const snippet of this._snippets) {

			const possibleSelections = snippet.computePossibleSelections();

			// for the first snippet find the placeholder (and its ranges)
			// that contain at least one selection. for all remaining snippets
			// the same placeholder (and their ranges) must be used.
			if (allPossibleSelections.size === 0) {
				for (const [index, ranges] of possibleSelections) {
					ranges.sort(Range.compareRangesUsingStarts);
					for (const selection of selections) {
						if (ranges[0].containsRange(selection)) {
							allPossibleSelections.set(index, []);
							break;
						}
					}
				}
			}

			if (allPossibleSelections.size === 0) {
				// return false if we couldn't associate a selection to
				// this (the first) snippet
				return false;
			}

			// add selections from 'this' snippet so that we know all
			// selections for this placeholder
			allPossibleSelections.forEach((array, index) => {
				const ranges = possibleSelections.get(index);
				if (ranges) {
					array.push(...ranges);
				} else {
					// this snippet doesn't have that placeholder anymore
					allPossibleSelections.delete(index);
				}
			});
		}

		// sort selections (and later placeholder-ranges). then walk both
		// arrays and make sure the placeholder-ranges contain the corresponding
		// selection
		selections.sort(Range.compareRangesUsingStarts);

		for (const [index, ranges] of allPossibleSelections) {
			if (ranges.length !== selections.length) {
				allPossibleSelections.delete(index);
				continue;
			}

			ranges.sort(Range.compareRangesUsingStarts);

			for (let i = 0; i < ranges.length; i++) {
				if (!ranges[i].containsRange(selections[i])) {
					allPossibleSelections.delete(index);
					continue;
				}
			}
		}

		// from all possible selections we have deleted those
		// that don't match with the current selection. if we don't
		// have any left, we don't have a selection anymore
		return allPossibleSelections.size > 0;
	}

	public getEnclosingRange(): Range | undefined {
		let result: Range | undefined;
		for (const snippet of this._snippets) {
			const snippetRange = snippet.getEnclosingRange();
			if (!result) {
				result = snippetRange;
			} else {
				result = result.plusRange(snippetRange!);
			}
		}
		return result;
	}
}
