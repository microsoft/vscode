/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dimension, h } from '../../../../base/browser/dom.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { CancellationToken, cancelOnDispose } from '../../../../base/common/cancellation.js';
import { arrayEqualsC } from '../../../../base/common/equals.js';
import { BugIndicatingError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, IReader, ISettableObservable, ITransaction, autorun, autorunWithStore, constObservable, derived, derivedOpts, mapObservableArrayCached, observableValue, transaction, waitForState } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyValue, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { bindContextKey, observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { OffsetRange } from '../../../common/core/ranges/offsetRange.js';
import { IDiffEditorOptions } from '../../../common/config/editorOptions.js';
import { Position } from '../../../common/core/position.js';
import { IRange, Range } from '../../../common/core/range.js';
import { ISelection, Selection } from '../../../common/core/selection.js';
import { DetailedLineRangeMapping, RangeMapping } from '../../../common/diff/rangeMapping.js';
import { IDiffEditor } from '../../../common/editorCommon.js';
import { IMultiDiffResourceId, MULTI_DIFF_EDITOR_SYNC_SPLIT_VIEW_SETTING } from '../../../common/multiDiffEditor.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { ICodeEditor } from '../../editorBrowser.js';
import { translatePosition } from '../diffEditor/utils.js';
import { allowsTrueInlineDiffRendering } from '../diffEditor/components/diffEditorViewZones/diffEditorViewZones.js';
import { CompressedVirtualizedScrollView, ICompressedVirtualizedScrollItem, ICompressedVirtualizedScrollItemContext } from './compressedVirtualizedScrollView.js';
import { ICompressedVirtualizedScrollLayout } from './compressedVirtualizedScrollLayout.js';
import { binaryFilePlaceholderContentHeight, DiffEditorItemBinding, DiffEditorItemTemplate, ISplitViewRatioSync } from './diffEditorItemTemplate.js';
import { IDocumentDiffItem } from './model.js';
import { formatDiffItemKey, formatUri, ILoggedDiffItem, MultiDiffEditorLogger } from './multiDiffEditorLogging.js';
import { IMultiDiffEditorVariantConfiguration } from './multiDiffEditorOptions.js';
import { DocumentDiffItemViewModel, MultiDiffEditorViewModel } from './multiDiffEditorViewModel.js';
import { RevealOptions } from './multiDiffEditorWidget.js';
import './style.css';
import { ManagedVirtualizedItem, VirtualizedItemManager } from './virtualizedItemManager.js';
import { IWorkbenchUIElementFactory } from './workbenchUIElementFactory.js';

export class MultiDiffEditorWidgetImpl extends Disposable {
	private readonly _scrollView;

	private readonly _elements;

	private readonly _optionsOverride: IObservable<IDiffEditorOptions>;

	public readonly scrollTop;
	public readonly scrollLeft;
	public readonly layoutDebugState: IObservable<IMultiDiffEditorLayoutDebugState>;

	/** Diff items whose content intersects the viewport, in document order. */
	public readonly visibleDiffItems: IObservable<readonly DocumentDiffItemViewModel[]>;

	/** Whether the viewport shows the end of the content, so that it cannot scroll further down. */
	public readonly isScrolledToEnd: IObservable<boolean>;

	private readonly _viewItemsInfo;

	private readonly _viewItems;

	private readonly _spaceBetweenPx;
	public readonly activeControl;

	private readonly _contextKeyService;
	private readonly _instantiationService;

	private readonly _logger: MultiDiffEditorLogger;

	/**
	 * When `true`, the automatic "select the first change" initialization that
	 * runs once the view model finishes loading does not move keyboard focus
	 * into the editor. Driven by {@link setPreserveFocusOnLoad} so a
	 * `preserveFocus` open (e.g. restored in the background or on a session
	 * switch) does not steal focus, while a normal user-initiated open does.
	 */
	private _preserveFocusOnLoad = false;

	constructor(
		private readonly _element: HTMLElement,
		private readonly _dimension: IObservable<Dimension | undefined>,
		private readonly _viewModel: IObservable<MultiDiffEditorViewModel | undefined>,
		private readonly _workbenchUIElementFactory: IWorkbenchUIElementFactory,
		private readonly _variantConfiguration: IMultiDiffEditorVariantConfiguration,
		private readonly _diffLayoutOptions: IObservable<IDiffEditorOptions | undefined>,
		private readonly _diffEditorOptions: IDiffEditorOptions | undefined,
		private readonly _paddingBottomPx: IObservable<number>,
		splitViewRatio: ISettableObservable<number | undefined>,
		@IContextKeyService private readonly _parentContextKeyService: IContextKeyService,
		@IInstantiationService private readonly _parentInstantiationService: IInstantiationService,
		@ILogService logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._logger = this._register(new MultiDiffEditorLogger(logService));
		this._optionsOverride = derived(this, reader => {
			return { ...this._diffEditorOptions, ...this._diffLayoutOptions.read(reader) };
		});
		const splitViewRatioSync: ISplitViewRatioSync = {
			enabled: observableConfigValue(MULTI_DIFF_EDITOR_SYNC_SPLIT_VIEW_SETTING, true, configurationService),
			ratio: splitViewRatio,
		};
		this._spaceBetweenPx = observableValue(this, 0);
		const paddingBottomItem = this._paddingBottomPx.map<ICompressedVirtualizedScrollItem>(this, size => ({
			size: constObservable(size),
			maxScroll: constObservable({ maxScroll: 0 }),
			render() { },
			hide() { },
		}));

		let viewItemsInfo!: IObservable<{ items: readonly VirtualizedViewItem[]; getItem: (viewModel: DocumentDiffItemViewModel) => VirtualizedViewItem }>;
		let viewItems!: IObservable<readonly VirtualizedViewItem[]>;
		// What the scroll view renders is disposed after it: disposing it otherwise makes the scroll view render once more,
		// such as its templates as their bindings dispose, which would create templates while the widget disposes.
		const renderedItemsStore = new DisposableStore();
		this._scrollView = this._register(new CompressedVirtualizedScrollView(
			this._element,
			this._dimension,
			this._spaceBetweenPx,
			context => {
				const sourceItems = derived(this, reader => this._viewModel.read(reader)?.items.read(reader) ?? []);
				const manager = renderedItemsStore.add(new VirtualizedItemManager<DocumentDiffItemViewModel, DiffEditorItemBinding, DiffEditorItemTemplate>(sourceItems, context, {
					getId: item => item,
					getTemplateId: () => 'diffEditor',
					getUnboundSize: item => derived(item, reader => {
						const headerHeight = this._variantConfiguration.headerHeight;
						if (item.collapsed.read(reader)) {
							return headerHeight;
						}
						if (item.isBinary) {
							return headerHeight
								+ this._variantConfiguration.contentBottomPadding
								+ binaryFilePlaceholderContentHeight;
						}
						return item.lastTemplateData.read(reader).expandedContentHeight;
					}),
					createTemplate: () => this._instantiationService.createInstance(
						DiffEditorItemTemplate,
						context.contentDomNode,
						context.overflowWidgetsDomNode,
						this._workbenchUIElementFactory,
						this._variantConfiguration,
						this._optionsOverride,
						splitViewRatioSync,
					),
					onDidBind: binding => {
						const selections = binding.item.lastTemplateData.get().selections;
						this._logger.log('acquired editor template', {
							file: formatUri(binding.item.modifiedUri ?? binding.item.originalUri),
							collapsed: binding.item.collapsed.get(),
							expectedExpandedContentHeight: binding.item.lastTemplateData.get().expandedContentHeight,
							selections: selections?.length ?? 0,
						});
						if (selections) {
							binding.editor.setSelections(selections);
						}
					},
					onWillUnbind: (binding, tx) => {
						this._logger.log('releasing editor template', {
							file: formatUri(binding.item.modifiedUri ?? binding.item.originalUri),
							contentHeight: binding.size.get(),
						});
						binding.item.lastTemplateData.set({
							expandedContentHeight: binding.getExpandedContentHeight(),
							selections: binding.editor.getSelections() ?? undefined,
							splitViewRatio: binding.editor.getSplitViewRatio(),
						}, tx);
					},
				}));
				const adaptedItems = mapObservableArrayCached(this, manager.virtualizedItems, (item, store) => {
					const adaptedItem = store.add(new VirtualizedViewItem(item, context.scrollLeft, this._logger));
					const data = this._lastDocStates?.[adaptedItem.getKey()];
					if (data) {
						transaction(tx => adaptedItem.setViewState(data, tx));
					}
					return adaptedItem;
				}).recomputeInitiallyAndOnChange(renderedItemsStore);
				viewItemsInfo = derived<{ items: readonly VirtualizedViewItem[]; getItem: (viewModel: DocumentDiffItemViewModel) => VirtualizedViewItem }>(this, reader => {
					const items = adaptedItems.read(reader);
					const map = new Map(items.map(item => [item.viewModel, item]));
					const restoredDocStates = items.filter(item => this._lastDocStates?.[item.getKey()] !== undefined).length;
					this._logger.log('view items updated', {
						items: items.length,
						restoredDocStates,
					});
					return { items, getItem: d => map.get(d)! };
				});
				viewItems = viewItemsInfo.map(this, items => items.items);
				return derived(this, reader => [...viewItems.read(reader), paddingBottomItem.read(reader)]);
			},
		));
		this._register(renderedItemsStore);
		this._viewItemsInfo = viewItemsInfo;
		this._viewItems = viewItems;
		this.scrollTop = this._scrollView.scrollTop;
		this.scrollLeft = this._scrollView.scrollLeft;
		this.layoutDebugState = derived(this, reader => {
			const layout = this._scrollView.layout.read(reader);
			const items = this._viewItems.read(reader);
			const geometryEdit = this._scrollView.lastGeometryEdit.read(reader);
			return {
				scrollLeft: this.scrollLeft.read(reader),
				scrollDimensions: this._scrollView.scrollDimensions.read(reader),
				layout: {
					revision: layout.revision,
					scrollTop: layout.scrollTop,
					logicalScrollHeight: layout.logicalScrollHeight,
					scrollHeight: layout.scrollHeight,
					renderedHeight: layout.renderedHeight,
					leadingScrollSlack: layout.leadingScrollSlack,
					trailingScrollSlack: layout.trailingScrollSlack,
					contentViewport: serializeOffsetRange(layout.contentViewport),
					renderedViewport: serializeOffsetRange(layout.renderedViewport),
					hiddenContentHeightAboveViewport: layout.hiddenContentHeightAboveViewport,
				},
				geometryEdit: geometryEdit ? {
					...geometryEdit,
					edits: geometryEdit.edits.map(edit => ({
						oldRange: serializeOffsetRange(edit.oldRange),
						newRange: serializeOffsetRange(edit.newRange),
					})),
				} : undefined,
				items: items.map((item, index) => item.getLayoutDebugState(reader, layout.items[index])),
			};
		});
		this.visibleDiffItems = derivedOpts<readonly DocumentDiffItemViewModel[]>({ owner: this, equalsFn: arrayEqualsC() }, reader => {
			const layout = this._scrollView.layout.read(reader);
			// Layout items are index-aligned with the view items (the trailing padding item is not a view item).
			return this._viewItems.read(reader)
				.filter((_item, index) => layout.items[index]?.visibility === 'visible')
				.map(item => item.viewModel);
		});
		this.isScrolledToEnd = derived(this, reader => {
			const layout = this._scrollView.layout.read(reader);
			return layout.contentViewport.endExclusive >= layout.logicalScrollHeight;
		});
		const variantClassNames = this._variantConfiguration.classNames.map(className => `.${className}`).join('');
		this._elements = h(`div.monaco-component.multiDiffEditor${variantClassNames}`, {}, [
			this._scrollView.domNode,
			h('div.placeholder@placeholder', {}, [h('div')]),
		]);
		this.activeControl = derived(this, reader => {
			const activeDiffItem = this._viewModel.read(reader)?.activeDiffItem.read(reader);
			if (!activeDiffItem) { return undefined; }
			const viewItem = this._viewItemsInfo.read(reader).getItem(activeDiffItem);
			return viewItem.template.read(reader)?.editor;
		});
		this._contextKeyService = this._register(this._parentContextKeyService.createScoped(this._element));
		this._instantiationService = this._register(this._parentInstantiationService.createChild(
			new ServiceCollection([IContextKeyService, this._contextKeyService])
		));

		this._contextKeyService.createKey(EditorContextKeys.inMultiDiffEditor.key, true);
		this._register(bindContextKey(EditorContextKeys.diffEditorAutomaticRenderSideBySide, this._contextKeyService, reader =>
			this.activeControl.read(reader)?.renderSideBySideInAutomaticMode.read(reader) ?? true));
		this._register(bindContextKey(EditorContextKeys.diffEditorTemporaryInlineMode, this._contextKeyService, reader =>
			this.activeControl.read(reader)?.temporaryInlineMode.read(reader) ?? false));

		this._lastDocStates = {};

		this._register(autorunWithStore((reader, store) => {
			const viewModel = this._viewModel.read(reader);
			if (viewModel && viewModel.contextKeys) {
				for (const [key, value] of Object.entries(viewModel.contextKeys)) {
					const contextKey = this._contextKeyService.createKey<ContextKeyValue>(key, undefined);
					contextKey.set(value);
					store.add(toDisposable(() => contextKey.reset()));
				}
			}
		}));

		const ctxAllCollapsed = this._parentContextKeyService.createKey<boolean>(EditorContextKeys.multiDiffEditorAllCollapsed.key, false);
		this._register(autorun((reader) => {
			const viewModel = this._viewModel.read(reader);
			if (viewModel) {
				const allCollapsed = viewModel.items.read(reader).every(item => item.collapsed.read(reader));
				ctxAllCollapsed.set(allCollapsed);
			}
		}));

		const ctxRenderSideBySide = this._parentContextKeyService.createKey<boolean>(EditorContextKeys.multiDiffEditorRenderSideBySide.key, true);
		this._register(autorun((reader) => {
			const renderSideBySide = this._diffLayoutOptions.read(reader)?.renderSideBySide;
			if (renderSideBySide !== undefined) {
				ctxRenderSideBySide.set(renderSideBySide);
			}
		}));

		// Files keep the shared split once they stop being synced, including files that are not rendered: when syncing is
		// turned off, and when their view model is detached or replaced, as syncing could be turned off before it is back.
		let syncedItems = new Set<DocumentDiffItemViewModel>();
		this._register(autorun(reader => {
			const items = new Set(splitViewRatioSync.enabled.read(reader) ? this._viewModel.read(reader)?.items.read(reader) : undefined);
			const unsyncedItems = [...syncedItems].filter(item => !items.has(item) && item.isAlive.read(undefined));
			syncedItems = items;
			if (unsyncedItems.length === 0) {
				return;
			}
			const ratio = splitViewRatioSync.ratio.read(undefined);
			transaction(tx => {
				for (const item of unsyncedItems) {
					const data = item.lastTemplateData.read(undefined);
					if (data.splitViewRatio !== ratio) {
						item.lastTemplateData.set({ ...data, splitViewRatio: ratio }, tx);
					}
				}
			});
		}));

		this._logger.logStateChanges({
			viewModel: this._viewModel,
			items: this._viewItems,
			spaceBetweenPx: this._spaceBetweenPx.get(),
			getScrollTop: () => this._scrollView.getScrollPosition().scrollTop,
			isPreserveFocusOnLoad: () => this._preserveFocusOnLoad,
		});

		const placeholderMessage = derived(reader => {
			const items = this._viewItems.read(reader);
			if (items.length > 0) { return undefined; }

			const vm = this._viewModel.read(reader);
			return (!vm || vm.isLoading.read(reader))
				? localize('loading', 'Loading...')
				: localize('noChangedFiles', 'No Changed Files');
		});

		this._register(autorun((reader) => {
			const message = placeholderMessage.read(reader);
			this._elements.placeholder.innerText = message ?? '';
			this._elements.placeholder.classList.toggle('visible', !!message);
		}));

		this._register(autorun(reader => {
			this._scrollView.scrollDimensions.read(reader);
			// A restored scroll offset applied before the model updated these
			// dimensions would be clamped against a stale (often 0) scrollHeight, so
			// apply it here once the dimensions are known.
			this._applyPendingScrollState();
		}));

		this._register(autorun(reader => {
			this._viewModel.read(reader);
			// A range waits for the diff of its file only in the view model that has the file.
			this._pendingRangeReveal.clear();
		}));

		_element.replaceChildren(this._elements.root);
		this._register(toDisposable(() => {
			_element.replaceChildren();
		}));

		// Automatically select the first change in the first file when items are loaded
		this._register(autorun(reader => {
			/** @description Initialize first change */
			const viewModel = this._viewModel.read(reader);
			if (!viewModel) {
				return;
			}

			// Only initialize when loading is complete
			if (!viewModel.isLoading.read(reader)) {
				const items = viewModel.items.read(reader);
				if (items.length === 0) {
					return;
				}

				// Only initialize if there's no active item yet
				const activeDiffItem = viewModel.activeDiffItem.read(reader);
				if (activeDiffItem) {
					return;
				}

				// Restore the persisted active item instead of selecting the first
				// change, so the restored scroll/collapsed state is preserved.
				if (this._restorePendingActiveDiffItem(viewModel, items)) {
					return;
				}

				this._logger.log('no active diff item after loading, selecting first change', { items: items.length });

				// Navigate to the first change using the existing navigation
				// logic. Whether this also moves keyboard focus into the editor
				// is driven by the last `setViewModel` call: an editor opened
				// with `preserveFocus` (e.g. restored in the background or on a
				// session switch) must not steal focus from wherever the user is
				// (such as the chat input), while a normal user-initiated open
				// focuses the first change so the editor is ready to use.
				this._navigateToChange('next', !this._preserveFocusOnLoad);
			}
		}));

	}

	public setScrollState(scrollState: { top?: number; left?: number; anchor?: IMultiDiffEditorScrollAnchor }): void {
		this._pendingScrollState = scrollState;
		this._hasAppliedPendingScrollState = false;
		this._lastPendingScrollDimensions = undefined;
		this._applyPendingScrollState();
	}

	/**
	 * Retries a restored scroll offset as dimensions change until it lands.
	 * Navigation away from the clamped offset with unchanged dimensions cancels restoration.
	 */
	private _applyPendingScrollState(): void {
		const pending = this._pendingScrollState;
		if (!pending) {
			return;
		}
		const anchored = pending.anchor && this._getAnchoredScrollTop(pending.anchor);
		const top = anchored ? anchored.top : pending.top;
		const dimensions = this._scrollView.scrollDimensions.get();
		const current = this._scrollView.getScrollPosition();
		const expectedTop = top === undefined ? current.scrollTop : Math.min(Math.max(0, top), Math.max(0, dimensions.scrollHeight - dimensions.height));
		const expectedLeft = pending.left === undefined ? current.scrollLeft : Math.min(Math.max(0, pending.left), Math.max(0, dimensions.scrollWidth - dimensions.width));
		const previousDimensions = this._lastPendingScrollDimensions;
		const dimensionsChanged = !previousDimensions
			|| previousDimensions.width !== dimensions.width
			|| previousDimensions.height !== dimensions.height
			|| previousDimensions.scrollWidth !== dimensions.scrollWidth
			|| previousDimensions.scrollHeight !== dimensions.scrollHeight;
		if (this._hasAppliedPendingScrollState && !dimensionsChanged && (current.scrollTop !== expectedTop || current.scrollLeft !== expectedLeft)) {
			this._pendingScrollState = undefined;
			this._hasAppliedPendingScrollState = false;
			this._lastPendingScrollDimensions = undefined;
			return;
		}
		this._scrollView.setScrollPosition({ scrollLeft: pending.left, scrollTop: top });
		const applied = this._scrollView.getScrollPosition();
		const topLanded = top === undefined || (applied.scrollTop >= top && (anchored?.fits ?? true));
		const leftLanded = pending.left === undefined || applied.scrollLeft >= pending.left;
		if (topLanded && leftLanded) {
			this._pendingScrollState = undefined;
			this._hasAppliedPendingScrollState = false;
			this._lastPendingScrollDimensions = undefined;
		} else {
			this._hasAppliedPendingScrollState = true;
			this._lastPendingScrollDimensions = dimensions;
		}
		this._logger.log('applied pending scroll state', {
			requested: { top: pending.top, left: pending.left },
			anchor: pending.anchor ? `${formatDiffItemKey(pending.anchor.key)} + ${pending.anchor.offset}${anchored ? '' : ' (not shown)'}` : undefined,
			applied: { top: applied.scrollTop, left: applied.scrollLeft },
			landed: topLanded && leftLanded,
		});
	}

	private _getScrollAnchor(): IMultiDiffEditorScrollAnchor | undefined {
		const layout = this._scrollView.layout.get();
		const viewItems = this._viewItems.get();
		const index = viewItems.findIndex((_item, index) => layout.items[index]?.contentRange.endExclusive > layout.contentViewport.start);
		if (index === -1) {
			return undefined;
		}
		return { key: viewItems[index].getKey(), offset: layout.contentViewport.start - layout.items[index].contentRange.start };
	}

	private _getAnchoredScrollTop(anchor: IMultiDiffEditorScrollAnchor): { readonly top: number; readonly fits: boolean } | undefined {
		const layout = this._scrollView.layout.get();
		const index = this._viewItems.get().findIndex(item => item.getKey() === anchor.key);
		const itemLayout = index === -1 ? undefined : layout.items[index];
		if (!itemLayout) {
			return undefined;
		}
		// Until the offset fits, such as into an estimated height, show the start of the diff so that it renders and is measured.
		const fits = anchor.offset < itemLayout.contentRange.length;
		return { top: Math.max(0, layout.leadingScrollSlack + itemLayout.contentRange.start + (fits ? anchor.offset : 0)), fits };
	}

	/**
	 * Clears any pending restoration state (documents, active item, scroll). Called
	 * when a new model is installed without a view state, so it cannot inherit the
	 * previous model's state for overlapping diff keys.
	 */
	public clearPendingRestorationState(): void {
		this._logger.log('cleared pending restoration state', {
			hadDocStates: !!this._lastDocStates,
			hadActiveDiffItemKey: !!this._lastActiveDiffItemKey,
			hadScrollState: !!this._pendingScrollState,
		});
		this._lastDocStates = undefined;
		this._lastActiveDiffItemKey = undefined;
		this._pendingScrollState = undefined;
		this._hasAppliedPendingScrollState = false;
		this._lastPendingScrollDimensions = undefined;
	}

	/**
	 * Controls whether the automatic first-change selection that runs once the
	 * view model finishes loading preserves focus instead of moving it into the
	 * editor. Set to `true` for `preserveFocus` opens so focus is not stolen
	 * from elsewhere.
	 */
	public setPreserveFocusOnLoad(preserveFocus: boolean): void {
		this._preserveFocusOnLoad = preserveFocus;
	}

	public getRootElement(): HTMLElement {
		return this._elements.root;
	}

	public getContextKeyService(): IContextKeyService {
		return this._contextKeyService;
	}

	public getScopedInstantiationService(): IInstantiationService {
		return this._instantiationService;
	}

	public resetWidthBasedLayout(): void {
		for (const item of this._viewItemsInfo.get().items) {
			item.template.get()?.editor.resetWidthBasedLayout();
		}
	}

	public reveal(resource: IMultiDiffResourceId, options?: RevealOptions): void {
		const viewItems = this._viewItems.get();
		const index = viewItems.findIndex(
			(item) => item.viewModel.originalUri?.toString() === resource.original?.toString()
				&& item.viewModel.modifiedUri?.toString() === resource.modified?.toString()
		);
		if (index === -1) {
			throw new BugIndicatingError('Resource not found in diff editor');
		}
		const viewItem = viewItems[index];
		this._viewModel.get()!.activeDiffItem.setCache(viewItem.viewModel, undefined);
		this._pendingRangeReveal.clear();

		const scrollTop = this._getItemTop(index);
		this._logger.log('reveal', {
			file: viewItem.getLabel(),
			index,
			scrollTop: `${this._scrollView.getScrollPosition().scrollTop} -> ${scrollTop}`,
			range: options?.range,
		});
		this._scrollView.setLogicalScrollPosition(scrollTop);

		if (!options?.range) {
			return;
		}
		if (viewItem.viewModel.diffEditorViewModel.isDiffUpToDate.get()) {
			this._revealRange(viewItem, options);
		} else {
			// The diff decides where a range shows, for example by hiding unchanged regions, so the range is revealed once the
			// diff is computed.
			const store = new DisposableStore();
			this._pendingRangeReveal.value = store;
			this._revealRangeOnceDiffIsComputed(viewItem, options, cancelOnDispose(store)).catch(onUnexpectedError);
		}
	}

	private async _revealRangeOnceDiffIsComputed(viewItem: VirtualizedViewItem, options: RevealOptions, token: CancellationToken): Promise<void> {
		// The diff of a file is not computed once the file is removed, which ends the wait too.
		await waitForState(derived(this, reader => !this._viewItems.read(reader).includes(viewItem) || viewItem.viewModel.diffEditorViewModel.isDiffUpToDate.read(reader)), isDone => isDone, undefined, token);
		// This continues after the transaction that sets the diff, in which the editors show the diff.
		if (!token.isCancellationRequested) {
			this._pendingRangeReveal.clear();
			this._revealRange(viewItem, options);
		}
	}

	/** Scrolls the list to the range of an item, if the item shows its editor. */
	private _revealRange(viewItem: VirtualizedViewItem, options: RevealOptions): void {
		const index = this._viewItems.get().indexOf(viewItem);
		const template = viewItem.template.get();
		if (!options.range || index === -1 || !template) {
			return;
		}
		// A collapsed item only shows its header, so it expands to show the range.
		viewItem.viewModel.collapsed.set(false, undefined);
		let side: 'original' | 'modified' = options.side ?? (viewItem.viewModel.originalUri ? 'original' : 'modified');
		let range = options.range;
		let offset: number | undefined;
		if (side === 'original' && !template.editor.renderSideBySide) {
			// An inline diff shows the original document where the modified document has it, except for deleted text.
			const mappings = template.editor.getDiffComputationResult()?.changes2 ?? [];
			const start = range.getStartPosition();
			const modifiedRange = mapToModifiedDocument(range, mappings);
			const change = mappings.find(mapping => mapping.original.contains(start.lineNumber));
			const innerChange = change && template.editor.useTrueInlineDiffRendering && allowsTrueInlineDiffRendering(change) ? findInnerChange(change, start) : undefined;
			if (innerChange) {
				// A true inline diff shows the original text of a change within lines in the modified editor, in front of its modified text.
				offset = template.getInjectedTextOffset(innerChange.modifiedRange.getStartPosition(), start.column - innerChange.originalRange.startColumn);
				range = modifiedRange ?? Range.fromPositions(innerChange.modifiedRange.getStartPosition());
			} else if (modifiedRange) {
				range = modifiedRange;
			} else {
				// Deleted text shows in view zones of the modified editor, which can neither reveal nor highlight a range in them.
				this._scrollToItemOffset(index, template.getDeletedTextOffset(start));
				return;
			}
			side = 'modified';
		}
		this._scrollToItemOffset(index, offset ?? template.getRangeOffset(side, range));
		const scrollLeft = template.revealRangeHorizontally(side, range);
		if (scrollLeft !== undefined) {
			// All items share the horizontal scroll position.
			this._scrollView.setScrollPosition({ scrollLeft });
		}
		if (options.highlight) {
			highlightRange(side === 'original' ? template.editor.getOriginalEditor() : template.editor.getModifiedEditor(), range);
		}
	}

	/**
	 * Scrolls the list to put an offset from the top of an item in the middle of the viewport, but not above the item. An
	 * item keeps its full height in the list, which scrolls its editor to the part in the viewport, so the list rather than
	 * the editor scrolls to a range.
	 */
	private _scrollToItemOffset(index: number, offset: number): void {
		const itemTop = this._getItemTop(index);
		const viewportHeight = this._scrollView.layout.get().contentViewport.length;
		this._scrollView.setLogicalScrollPosition(Math.max(itemTop, itemTop + offset - viewportHeight / 2));
	}

	/** Returns the offset of an item from the top of the list. */
	private _getItemTop(index: number): number {
		const viewItems = this._viewItems.get();
		let top = 0;
		for (let i = 0; i < index; i++) {
			top += viewItems[i].contentHeight.get() + this._spaceBetweenPx.get();
		}
		return top;
	}

	public getViewState(): IMultiDiffEditorViewState {
		const viewState: IMultiDiffEditorViewState = {
			scrollState: {
				top: this.scrollTop.get(),
				left: this.scrollLeft.get(),
			},
			scrollAnchor: this._getScrollAnchor(),
			docStates: Object.fromEntries(this._viewItems.get().map(i => [i.getKey(), i.getViewState()])),
			activeDiffItemKey: this._viewModel.get()?.activeDiffItem.get()?.getKey(),
		};
		if (this._logger.isEnabled) {
			const docStates = Object.values(viewState.docStates ?? {});
			this._logger.log('get view state', {
				scrollTop: viewState.scrollState.top,
				scrollLeft: viewState.scrollState.left,
				scrollAnchor: viewState.scrollAnchor ? `${formatDiffItemKey(viewState.scrollAnchor.key)} + ${viewState.scrollAnchor.offset}` : undefined,
				docStates: docStates.length,
				collapsed: docStates.filter(s => s.collapsed).length,
				activeDiffItem: formatDiffItemKey(viewState.activeDiffItemKey),
			});
		}
		return viewState;
	}

	/** This accounts for documents that are not loaded yet. */
	private _lastDocStates: IMultiDiffEditorViewState['docStates'];

	/**
	 * The active diff item to restore once the documents are loaded. Restoring it
	 * suppresses the automatic first-change navigation (which would expand the
	 * first file and reset scroll), so the restored state wins. Consumed once.
	 */
	private _lastActiveDiffItemKey: string | undefined;

	/** A restored scroll offset waiting for the scrollable dimensions to be known. */
	private _pendingScrollState: { top?: number; left?: number; anchor?: IMultiDiffEditorScrollAnchor } | undefined;
	private _hasAppliedPendingScrollState = false;
	private _lastPendingScrollDimensions: { readonly width: number; readonly height: number; readonly scrollWidth: number; readonly scrollHeight: number } | undefined;

	/** A range to reveal once the diff of its file is computed. */
	private readonly _pendingRangeReveal = this._register(new MutableDisposable<DisposableStore>());

	public setViewState(viewState: IMultiDiffEditorViewState, tx?: ITransaction): void {
		if (this._logger.isEnabled) {
			const docStates = Object.values(viewState.docStates ?? {});
			this._logger.log('set view state', {
				scrollTop: viewState.scrollState.top,
				scrollLeft: viewState.scrollState.left,
				scrollAnchor: viewState.scrollAnchor ? `${formatDiffItemKey(viewState.scrollAnchor.key)} + ${viewState.scrollAnchor.offset}` : undefined,
				docStates: docStates.length,
				collapsed: docStates.filter(s => s.collapsed).length,
				activeDiffItem: formatDiffItemKey(viewState.activeDiffItemKey),
				viewItems: this._viewItems.get().length,
			});
		}
		this.setScrollState({ ...viewState.scrollState, anchor: viewState.scrollAnchor });

		this._lastDocStates = viewState.docStates;
		this._lastActiveDiffItemKey = viewState.activeDiffItemKey;

		const applyDocStates = (tx: ITransaction) => {
			if (viewState.docStates) {
				for (const i of this._viewItems.get()) {
					const state = viewState.docStates[i.getKey()];
					if (state) {
						i.setViewState(state, tx);
					}
				}
			}
		};
		if (tx) {
			applyDocStates(tx);
		} else {
			transaction(applyDocStates);
		}

		// If the documents are already loaded, restore the active item now (this
		// overrides the first-change selection the init autorun may have made);
		// otherwise the init autorun restores it once loading completes.
		const viewModel = this._viewModel.get();
		if (viewModel) {
			this._restorePendingActiveDiffItem(viewModel, viewModel.items.get());
		}
	}

	/**
	 * Restores the persisted active diff item (if any) onto the view model, so the
	 * automatic first-change navigation is skipped. On an explicit (non-preserve-focus)
	 * open it also moves focus into the restored item's editor, mirroring the
	 * first-change navigation it replaces. Returns whether it was applied.
	 */
	private _restorePendingActiveDiffItem(viewModel: MultiDiffEditorViewModel, items: readonly DocumentDiffItemViewModel[]): boolean {
		const key = this._lastActiveDiffItemKey;
		if (key === undefined || items.length === 0) {
			return false;
		}
		this._lastActiveDiffItemKey = undefined;
		const target = items.find(i => i.getKey() === key);
		if (!target) {
			if (this._logger.isEnabled) {
				this._logger.log('persisted active diff item not found', {
					key: formatDiffItemKey(key),
					availableKeys: items.map(i => formatDiffItemKey(i.getKey())),
				});
			}
			return false;
		}
		this._logger.log('restored active diff item', { file: target.modifiedUri ?? target.originalUri, preserveFocus: this._preserveFocusOnLoad });
		viewModel.activeDiffItem.setCache(target, undefined);

		if (!this._preserveFocusOnLoad) {
			this._viewItemsInfo.get().getItem(target).binding.get()?.focus();
		}
		return true;
	}

	public findDocumentDiffItem(resource: URI): IDocumentDiffItem | undefined {
		const item = this._viewItems.get().find(v =>
			v.viewModel.modifiedUri?.toString() === resource.toString()
			|| v.viewModel.originalUri?.toString() === resource.toString()
		);
		return item?.viewModel.documentDiffItem;
	}

	public focus(): boolean {
		const activeDiffItem = this._viewModel.get()?.activeDiffItem.get();
		if (!activeDiffItem) {
			return false;
		}
		const binding = this._viewItemsInfo.get().getItem(activeDiffItem).binding.get();
		binding?.focus();
		return binding !== undefined;
	}

	public tryGetCodeEditor(resource: URI): { diffEditor: IDiffEditor; editor: ICodeEditor } | undefined {
		const item = this._viewItems.get().find(v =>
			v.viewModel.modifiedUri?.toString() === resource.toString()
			|| v.viewModel.originalUri?.toString() === resource.toString()
		);
		const editor = item?.template.get()?.editor;
		if (!editor || item.viewModel.isBinary) {
			return undefined;
		}

		if (item.viewModel.modifiedUri?.toString() === resource.toString()) {
			return { diffEditor: editor, editor: editor.getModifiedEditor() };
		} else {
			return { diffEditor: editor, editor: editor.getOriginalEditor() };
		}
	}

	public goToNextChange(): void {
		this._navigateToChange('next');
	}

	public goToPreviousChange(): void {
		this._navigateToChange('previous');
	}

	private _navigateToChange(direction: 'next' | 'previous', focusEditor: boolean = true): void {
		const viewItems = this._viewItems.get();
		if (viewItems.length === 0) {
			return;
		}

		const activeViewModel = this._viewModel.get()?.activeDiffItem.get();
		const currentIndex = activeViewModel ? viewItems.findIndex(v => v.viewModel === activeViewModel) : -1;

		this._logger.log('navigate to change', { direction, focusEditor, currentIndex, items: viewItems.length });

		// Start with first file if no active item
		if (currentIndex === -1) {
			this._goToFile(0, 'first', focusEditor);
			return;
		}

		// Try current file first - expand if collapsed
		const currentItem = viewItems[currentIndex];
		if (currentItem.viewModel.collapsed.get()) {
			this._logger.log('expanding collapsed item to navigate within it', { file: currentItem.getLabel() });
			currentItem.viewModel.collapsed.set(false, undefined);
		}

		const editor = currentItem.template.get()?.editor;
		if (editor?.getDiffComputationResult()?.changes2?.length) {
			const pos = editor.getModifiedEditor().getPosition()?.lineNumber || 1;
			const changes = editor.getDiffComputationResult()!.changes2!;
			const hasNext = direction === 'next' ? changes.some(c => c.modified.startLineNumber > pos) : changes.some(c => c.modified.endLineNumberExclusive <= pos);

			if (hasNext) {
				editor.goToDiff(direction);
				return;
			}
		}

		// Move to next/previous file
		const nextIndex = (currentIndex + (direction === 'next' ? 1 : -1) + viewItems.length) % viewItems.length;
		this._goToFile(nextIndex, direction === 'next' ? 'first' : 'last', focusEditor);
	}

	private _goToFile(index: number, position: 'first' | 'last', focusEditor: boolean = true): void {
		const item = this._viewItems.get()[index];
		const wasCollapsed = item.viewModel.collapsed.get();
		this._logger.log('go to file', { file: item.getLabel(), index, position, focusEditor, wasCollapsed });
		if (wasCollapsed) {
			item.viewModel.collapsed.set(false, undefined);
		}

		this.reveal({ original: item.viewModel.originalUri, modified: item.viewModel.modifiedUri });

		const editor = item.template.get()?.editor;
		if (editor?.getDiffComputationResult()?.changes2?.length) {
			if (position === 'first') {
				editor.revealFirstDiff();
			} else {
				const lastChange = editor.getDiffComputationResult()!.changes2!.at(-1)!;
				const modifiedEditor = editor.getModifiedEditor();
				modifiedEditor.setPosition({ lineNumber: lastChange.modified.startLineNumber, column: 1 });
				modifiedEditor.revealLineInCenter(lastChange.modified.startLineNumber);
			}
		}
		if (focusEditor) {
			item.binding.get()?.focus();
		}
	}

}

function highlightRange(targetEditor: ICodeEditor, range: IRange) {
	const modelNow = targetEditor.getModel();
	const decorations = targetEditor.createDecorationsCollection([{ range, options: { description: 'symbol-navigate-action-highlight', className: 'symbolHighlight' } }]);
	setTimeout(() => {
		if (targetEditor.getModel() === modelNow) {
			decorations.clear();
		}
	}, 350);
}

/**
 * Maps a range of the original document to the modified document, or returns undefined for a range that starts in
 * deleted text.
 */
function mapToModifiedDocument(range: Range, mappings: readonly DetailedLineRangeMapping[]): Range | undefined {
	const start = range.getStartPosition();
	const change = mappings.find(mapping => mapping.original.contains(start.lineNumber));
	if (change && !change.innerChanges && change.modified.isEmpty) {
		return undefined;
	}
	if (change && findInnerChange(change, start)?.modifiedRange.isEmpty()) {
		return undefined;
	}
	return Range.fromPositions(translateEdge(start, mappings, 'start'), translateEdge(range.getEndPosition(), mappings, 'end'));
}

/** Returns the inner change whose original text contains a position. The text after an inner change starts at its end. */
function findInnerChange(change: DetailedLineRangeMapping, position: Position): RangeMapping | undefined {
	return change.innerChanges?.find(inner => inner.originalRange.containsPosition(position) && !inner.originalRange.getEndPosition().equals(position));
}

/**
 * Maps the start or the end of a range of the original document to the modified document. An edge that only touches
 * replaced text maps to the edge of its replacement, so that the range does not include the replacement, to which
 * {@link translatePosition} maps the edge. An edge in a change without inner changes, which the legacy diff algorithm
 * computes for larger changes, maps to that edge of the change's modified lines.
 */
function translateEdge(position: Position, mappings: readonly DetailedLineRangeMapping[], edge: 'start' | 'end'): Position {
	const change = findLast(mappings, mapping => mapping.original.startLineNumber <= position.lineNumber);
	if (change && !change.innerChanges && change.original.contains(position.lineNumber)) {
		return new Position(edge === 'start' ? change.modified.startLineNumber : change.modified.endLineNumberExclusive, 1);
	}
	const touched = change?.innerChanges?.find(inner => !inner.originalRange.isEmpty() && position.equals(edge === 'start' ? inner.originalRange.getEndPosition() : inner.originalRange.getStartPosition()));
	if (touched) {
		return edge === 'start' ? touched.modifiedRange.getEndPosition() : touched.modifiedRange.getStartPosition();
	}
	const translated = translatePosition(position, mappings);
	return edge === 'start' ? translated.getStartPosition() : translated.getEndPosition();
}

export interface IMultiDiffEditorViewState {
	scrollState: { top: number; left: number };
	/** The diff at the top of the viewport and the offset into it, which restores regardless of the heights of the diffs above it. */
	scrollAnchor?: IMultiDiffEditorScrollAnchor;
	docStates?: Record<string, IMultiDiffDocState>;
	/** Key ({@link DocumentDiffItemViewModel.getKey}) of the active diff item, if any. */
	activeDiffItemKey?: string;
}

interface IMultiDiffEditorScrollAnchor {
	key: string;
	offset: number;
}

interface IMultiDiffDocState {
	collapsed: boolean;
	selections?: ISelection[];
}

export interface IMultiDiffEditorLayoutDebugState {
	readonly scrollLeft: number;
	readonly scrollDimensions: {
		readonly width: number;
		readonly height: number;
		readonly scrollWidth: number;
		readonly scrollHeight: number;
	};
	readonly layout: {
		readonly revision: number;
		readonly scrollTop: number;
		readonly logicalScrollHeight: number;
		readonly scrollHeight: number;
		readonly renderedHeight: number;
		readonly leadingScrollSlack: number;
		readonly trailingScrollSlack: number;
		readonly contentViewport: ISerializedOffsetRange;
		readonly renderedViewport: ISerializedOffsetRange;
		readonly hiddenContentHeightAboveViewport: number;
	};
	readonly geometryEdit: {
		readonly fromRevision: number;
		readonly toRevision: number;
		readonly edits: readonly {
			readonly oldRange: ISerializedOffsetRange;
			readonly newRange: ISerializedOffsetRange;
		}[];
		readonly anchorKind: 'viewportTop' | 'viewportBottom' | 'logical' | 'item';
		readonly anchorOffset: number;
		readonly mappedAnchorOffset: number;
		readonly anchorViewportOffset: number;
		readonly desiredScrollTop: number;
		readonly appliedScrollTop: number;
		readonly leadingScrollSlack: number;
		readonly trailingScrollSlack: number;
	} | undefined;
	readonly items: readonly IMultiDiffEditorItemLayoutDebugState[];
}

interface IMultiDiffEditorItemLayoutDebugState {
	readonly key: string;
	readonly label: string;
	readonly originalUri: string | null;
	readonly modifiedUri: string | null;
	readonly collapsed: boolean;
	readonly hasTemplate: boolean;
	readonly verticalState: {
		readonly contentHeight: number;
		readonly itemViewportOffset: number;
	};
	readonly maxScroll: number;
	readonly layout: {
		readonly contentRange: ISerializedOffsetRange;
		readonly renderedRange: ISerializedOffsetRange;
		readonly maxScrollOffset: number;
		readonly scrollOffset: number;
		readonly visibility: 'before' | 'visible' | 'after';
	};
}

interface ISerializedOffsetRange {
	readonly start: number;
	readonly endExclusive: number;
}

function serializeOffsetRange(range: OffsetRange): ISerializedOffsetRange {
	return { start: range.start, endExclusive: range.endExclusive };
}

class VirtualizedViewItem extends Disposable implements ILoggedDiffItem, ICompressedVirtualizedScrollItem {
	public readonly size;
	public readonly contentHeight;
	public readonly maxScroll;
	public readonly template;
	public readonly binding;
	public readonly viewModel;

	public get collapsed(): IObservable<boolean> { return this.viewModel.collapsed; }

	public getLayoutDebugState(reader: IReader, layout: ICompressedVirtualizedScrollLayout['items'][number]): IMultiDiffEditorItemLayoutDebugState {
		const binding = this.binding.read(reader);
		return {
			key: this.getKey(),
			label: this.getLabel(),
			originalUri: this.viewModel.originalUri?.toString() ?? null,
			modifiedUri: this.viewModel.modifiedUri?.toString() ?? null,
			collapsed: this.collapsed.read(reader),
			hasTemplate: binding !== undefined,
			verticalState: {
				contentHeight: this.size.read(reader),
				itemViewportOffset: layout.scrollOffset,
			},
			maxScroll: this.maxScroll.read(reader).maxScroll,
			layout: {
				contentRange: serializeOffsetRange(layout.contentRange),
				renderedRange: serializeOffsetRange(layout.renderedRange),
				maxScrollOffset: layout.maxScrollOffset,
				scrollOffset: layout.scrollOffset,
				visibility: layout.visibility,
			},
		};
	}

	private readonly _isFocused;

	constructor(
		private readonly _managedItem: ManagedVirtualizedItem<DocumentDiffItemViewModel, DiffEditorItemBinding, DiffEditorItemTemplate>,
		private readonly _scrollLeft: IObservable<number>,
		private readonly _logger: MultiDiffEditorLogger,
	) {
		super();
		this.size = _managedItem.size;
		this.contentHeight = this.size;
		this.maxScroll = _managedItem.maxScroll;
		this.template = _managedItem.template;
		this.binding = _managedItem.binding;
		this.viewModel = _managedItem.item;
		this._isFocused = derived(this, reader => this.template.read(reader)?.isFocused.read(reader) ?? false);

		this.viewModel.setIsFocused(this._isFocused, undefined);

		this._register(autorun((reader) => {
			const scrollLeft = this._scrollLeft.read(reader);
			this.binding.read(reader)?.setScrollLeft(scrollLeft);
		}));
	}

	public override toString(): string {
		return `VirtualViewItem(${this.viewModel.modifiedUri?.toString() ?? this.viewModel.originalUri?.toString()})`;
	}

	public getKey(): string {
		return this.viewModel.getKey();
	}

	/** Short, log friendly name of this item. */
	public getLabel(): string {
		return formatUri(this.viewModel.modifiedUri ?? this.viewModel.originalUri);
	}

	public getViewState(): IMultiDiffDocState {
		transaction(tx => {
			this._updateTemplateData(tx);
		});
		return {
			collapsed: this.viewModel.collapsed.get(),
			selections: this.viewModel.lastTemplateData.get().selections,
		};
	}

	public setViewState(viewState: IMultiDiffDocState, tx: ITransaction): void {
		this._logger.log('item view state restored', { file: this.getLabel(), collapsed: viewState.collapsed, selections: viewState.selections?.length ?? 0 });
		this.viewModel.collapsed.set(viewState.collapsed, tx);

		this._updateTemplateData(tx);
		const data = this.viewModel.lastTemplateData.get();
		const selections = viewState.selections?.map(Selection.liftSelection);
		this.viewModel.lastTemplateData.set({
			...data,
			selections,
		}, tx);
		const binding = this.binding.get();
		if (binding && selections) {
			binding.editor.setSelections(selections);
		}
	}

	private _updateTemplateData(tx: ITransaction): void {
		const binding = this.binding.get();
		if (!binding) { return; }
		this.viewModel.lastTemplateData.set({
			expandedContentHeight: binding.getExpandedContentHeight(),
			selections: binding.editor.getSelections() ?? undefined,
			splitViewRatio: binding.editor.getSplitViewRatio(),
		}, tx);
	}

	public hide(): void {
		this._managedItem.hide();
	}

	public render(verticalSpace: OffsetRange, offset: number, width: number, viewPort: OffsetRange, context: ICompressedVirtualizedScrollItemContext): void {
		this._managedItem.render(verticalSpace, offset, width, viewPort, context);
	}
}
