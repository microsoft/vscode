/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, derivedObservableWithCache, IObservable, transaction } from '../../../../../base/common/observable.js';
import { isDefined } from '../../../../../base/common/types.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { observableCodeEditor } from '../../../../../editor/browser/observableCodeEditor.js';
import { RevealPreference, UnchangedRegion } from '../../../../../editor/browser/widget/diffEditor/diffEditorViewModel.js';
import { bindUnchangedRegionControls, CollapsedCodeOverlayWidget, HideUnchangedRegionsFeature, IDiffEditorBreadcrumbsSource } from '../../../../../editor/browser/widget/diffEditor/features/hideUnchangedRegionsFeature.js';
import { applyViewZones, PlaceholderViewZone } from '../../../../../editor/browser/widget/diffEditor/utils.js';
import { diffEditorDefaultOptions } from '../../../../../editor/common/config/diffEditor.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { CursorChangeReason } from '../../../../../editor/common/cursorEvents.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { LineRangeMapping } from '../model/mapping.js';
import { MergeEditorViewModel } from './viewModel.js';

interface MergeRegion {
	readonly region: UnchangedRegion;
	readonly input1: number;
	readonly input2: number;
}

/** Take the gaps in the union of all three base diffs, including result-only edits.
 * A zero-length insertion still separates the gaps on either side of it. */
export function computeMergeUnchangedRegions(
	baseLineCount: number,
	input1: readonly LineRangeMapping[],
	input2: readonly LineRangeMapping[],
	result: readonly LineRangeMapping[],
	context: number,
	minimum: number,
	previous: readonly MergeRegion[] = [],
): readonly MergeRegion[] {
	const changes = [input1, input2, result].flatMap((diffs, pane) => diffs.map(diff => ({ pane, diff })))
		.sort((a, b) => a.diff.inputRange.startLineNumber - b.diff.inputRange.startLineNumber);
	if (!changes.length) { return []; }

	const regions: MergeRegion[] = [];
	const delta = [0, 0, 0];
	let start = 1;
	let previousIndex = 0;
	function addGap(end: number): void {
		const length = end - start;
		if (length < Math.max(1, minimum)) { return; }
		// Base coordinates are stable when accepting or typing in the result.
		while (previousIndex < previous.length && previous[previousIndex].region.originalUnchangedRange.endLineNumberExclusive <= start) {
			previousIndex++;
		}
		const old = previous[previousIndex];
		const resultStart = start + delta[2];
		const input1 = start + delta[0];
		const input2 = start + delta[1];
		if (old && old.region.originalLineNumber === start && old.region.lineCount === length
			&& old.region.modifiedLineNumber === resultStart && old.input1 === input1 && old.input2 === input2) {
			regions.push(old);
			return;
		}
		const region = new UnchangedRegion(start, resultStart, length, 0, 0);
		if (old && old.region.originalUnchangedRange.intersectsStrict(region.originalUnchangedRange)) {
			const hidden = old.region.getHiddenOriginalRange(undefined);
			region.setState(hidden.startLineNumber - start, end - hidden.endLineNumberExclusive, undefined);
		}
		regions.push({ region, input1, input2 });
	}

	for (const { pane, diff } of changes) {
		addGap(diff.inputRange.startLineNumber - context);
		start = Math.max(start, diff.inputRange.endLineNumberExclusive + context);
		delta[pane] = diff.resultingDeltaFromOriginalToModified;
	}
	addGap(baseLineCount + 1);
	return equals(previous, regions) ? previous : regions;
}

export class MergeEditorUnchangedRegions extends Disposable {
	private readonly viewZones;

	constructor(
		viewModel: MergeEditorViewModel,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		const { model } = viewModel;
		const defaults = diffEditorDefaultOptions.hideUnchangedRegions;
		const enabled = observableConfigValue('diffEditor.hideUnchangedRegions.enabled', defaults.enabled, configurationService);
		const context = observableConfigValue('diffEditor.hideUnchangedRegions.contextLineCount', defaults.contextLineCount, configurationService);
		const minimum = observableConfigValue('diffEditor.hideUnchangedRegions.minimumLineCount', defaults.minimumLineCount, configurationService);
		const reveal = observableConfigValue('diffEditor.hideUnchangedRegions.revealLineCount', defaults.revealLineCount, configurationService);
		const regions = derivedObservableWithCache<readonly MergeRegion[]>(this, (reader, last) => {
			if (!model.isUpToDate.read(reader)) { return last ?? []; }
			return computeMergeUnchangedRegions(model.base.getLineCount(),
				model.baseInput1Diffs.read(reader), model.baseInput2Diffs.read(reader), model.baseResultDiffs.read(reader),
				Math.max(0, context.read(reader)), minimum.read(reader), last);
		});

		this.viewZones = derived(this, reader => {
			const zones = new Map<ICodeEditor, IObservable<readonly PlaceholderViewZone[]>>();
			if (!enabled.read(reader)) { return zones; }
			const source = reader.store.add(HideUnchangedRegionsFeature._breadcrumbsSourceFactory.read(reader)(model.resultTextModel, instantiationService));
			const addPane = (editor: ICodeEditor, start: (r: MergeRegion) => number) => {
				zones.set(editor, bindPane(editor, start, regions, reveal, source, instantiationService, reader.store));
			};
			addPane(viewModel.inputCodeEditorView1.editor, r => r.input1);
			addPane(viewModel.inputCodeEditorView2.editor, r => r.input2);
			addPane(viewModel.resultCodeEditorView.editor, r => r.region.modifiedLineNumber);
			const base = viewModel.baseCodeEditorView.read(reader);
			if (base) { addPane(base.editor, r => r.region.originalLineNumber); }
			return zones;
		});
	}

	public between(left: ICodeEditor, right: ICodeEditor) {
		return this.viewZones.map((zones, reader) => ({
			origViewZones: zones.get(left)?.read(reader) ?? [],
			modViewZones: zones.get(right)?.read(reader) ?? [],
		}));
	}
}

function bindPane(
	editor: ICodeEditor,
	start: (r: MergeRegion) => number,
	regions: IObservable<readonly MergeRegion[]>,
	reveal: IObservable<number>,
	source: IDiffEditorBreadcrumbsSource,
	instantiationService: IInstantiationService,
	store: DisposableStore,
): IObservable<readonly PlaceholderViewZone[]> {
	const projected = regions.map(items => items.map(item => {
		const offset = start(item) - item.region.modifiedLineNumber;
		return { region: item.region, offset, range: item.region.modifiedUnchangedRange.delta(offset) };
	}));
	// Only the optional base view keeps a separate glyph margin.
	const useLineDecorations = observableCodeEditor(editor).getOption(EditorOption.glyphMargin).map(visible => !visible);
	store.add(bindUnchangedRegionControls(editor, projected, useLineDecorations));
	store.add(autorun(reader => {
		const hidden = projected.read(reader).map(({ region, offset }) => region.getHiddenModifiedRange(reader).delta(offset).toInclusiveRange());
		editor.setHiddenAreas(hidden.filter(isDefined), store);
	}));
	store.add(toDisposable(() => editor.setHiddenAreas([], store)));
	const zones = derived(reader => projected.read(reader).filter(({ region }) => !region.shouldHideControls(reader)).map(({ region, offset, range }) => {
		const afterLine = derived(reader => region.getHiddenModifiedRange(reader).startLineNumber + offset - 1);
		const zone = new PlaceholderViewZone(afterLine, CollapsedCodeOverlayWidget.height);
		reader.store.add(instantiationService.createInstance(CollapsedCodeOverlayWidget,
			editor, zone, region, range, false, source,
			line => region.showModifiedLine(line, RevealPreference.FromBottom, undefined), reveal, undefined, false));
		return zone;
	}));
	store.add(applyViewZones(editor, zones));
	store.add(editor.onDidChangeCursorPosition(e => {
		if (e.reason === CursorChangeReason.ContentFlush) { return; }
		transaction(tx => {
			for (const { region, offset } of projected.get()) {
				for (const position of [e.position, ...e.secondaryPositions]) {
					const line = position.lineNumber - offset;
					if (region.getHiddenModifiedRange(undefined).contains(line)) {
						region.showModifiedLine(line, RevealPreference.FromCloserSide, tx);
					}
				}
			}
		});
	}));
	return zones;
}
