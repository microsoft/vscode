/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, addStandardDisposableListener, append, $, EventHelper, EventType, getWindow, isActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import * as aria from '../../../../base/browser/ui/aria/aria.js';
import { HoverStyle } from '../../../../base/browser/ui/hover/hover.js';
import { Delayer, Limiter } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { ISCMProvider, ISCMRepository, ISCMResource, ISCMResourceGroup, ISCMResourceSearchMatchElement, ISCMService, SCM_RESOURCE_SEARCH_MATCH_ID_PREFIX } from '../common/scm.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CONTENT_SEARCH_DEBOUNCE_MS = 150;
const CONTENT_SEARCH_CONCURRENCY = 10;
const CONTENT_SEARCH_MAX_FILE_SIZE = 5 * 1024 * 1024;
const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 200;
const PREVIEW_BEFORE_MAX_CHARS = 24;
const PREVIEW_AFTER_MAX_CHARS = 120;

let nextLiquidFilterId = 0;

/**
 * Search mode for filtering changed files in the Source Control view.
 */
export const enum SCMResourceSearchMode {
	Path = 'path',
	Content = 'content'
}

/**
 * Public state snapshot for a repository's resource search field.
 */
export interface ISCMResourceSearchState {
	readonly value: string;
	readonly mode: SCMResourceSearchMode;
	readonly isSearching: boolean;
}

interface ISCMContentMatch {
	readonly lineNumber: number;
	readonly startColumn: number;
	readonly endColumn: number;
	readonly previewBefore: string;
	readonly previewMatch: string;
	readonly previewAfter: string;
	readonly fullLine: string;
}

interface IRepositorySearchEntry {
	repository: ISCMRepository;
	value: string;
	mode: SCMResourceSearchMode;
	isSearching: boolean;
	matchesByUri: Map<string, readonly ISCMContentMatch[]> | undefined;
	matchElementsCache: WeakMap<ISCMResource, readonly ISCMResourceSearchMatchElement[]>;
	cts: CancellationTokenSource | undefined;
	readonly delayer: Delayer<void>;
}

function buildLinePreview(lineText: string, matchStart: number, matchEnd: number): { previewBefore: string; previewMatch: string; previewAfter: string; fullLine: string } {
	const leadingWhitespace = lineText.length - lineText.trimStart().length;
	const trimStart = Math.min(leadingWhitespace, matchStart);
	let previewBefore = lineText.slice(trimStart, matchStart);
	if (previewBefore.length > PREVIEW_BEFORE_MAX_CHARS) {
		previewBefore = '…' + previewBefore.slice(previewBefore.length - PREVIEW_BEFORE_MAX_CHARS);
	}
	const previewMatch = lineText.slice(matchStart, matchEnd);
	const previewAfter = lineText.slice(matchEnd, matchEnd + PREVIEW_AFTER_MAX_CHARS).trimEnd();
	return { previewBefore, previewMatch, previewAfter, fullLine: lineText };
}

function getDefaultState(): ISCMResourceSearchState {
	return {
		value: '',
		mode: SCMResourceSearchMode.Path,
		isSearching: false
	};
}

export const ISCMResourceSearchService = createDecorator<ISCMResourceSearchService>('scmResourceSearch');

export interface ISCMResourceSearchService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeState: Event<ISCMProvider>;
	readonly onDidChangeFilter: Event<ISCMProvider>;

	getState(provider: ISCMProvider): ISCMResourceSearchState;
	hasSearchQuery(provider: ISCMProvider): boolean;
	isFiltering(provider: ISCMProvider): boolean;
	setQuery(repository: ISCMRepository, value: string): void;
	setMode(repository: ISCMRepository, mode: SCMResourceSearchMode): void;
	refreshContentSearch(repository: ISCMRepository): void;
	onDidHideView(): void;
	matchesResource(resource: ISCMResource): boolean;
	isContentSearchActive(provider: ISCMProvider): boolean;
	hasAnyActiveContentSearch(): boolean;
	hasResourceMatches(resource: ISCMResource): boolean;
	getResourceMatchElements(resource: ISCMResource): readonly ISCMResourceSearchMatchElement[];
	getMatchingResourceCount(group: ISCMResourceGroup): number;
}

export function isSCMCommitCommand(commandId: string, repository?: ISCMRepository): boolean {
	if (repository?.provider.acceptInputCommand?.id === commandId) {
		return true;
	}
	return commandId.startsWith('git.commit') && !commandId.startsWith('git.commitMessage');
}

export async function ensureResourceSearchClearedBeforeCommit(
	repository: ISCMRepository | undefined,
	searchService: ISCMResourceSearchService,
	dialogService: IDialogService
): Promise<boolean> {
	if (!repository || !searchService.hasSearchQuery(repository.provider)) {
		return true;
	}

	await dialogService.warn(
		localize('scmClearSearchBeforeCommitMessage', "Clear the search field before committing."),
		localize('scmClearSearchBeforeCommitDetail', "The Source Control file list is currently filtered by your search. Clear the search field first so you can review all staged and changed files before committing.")
	);
	return false;
}

/**
 * Tracks per-repository search queries, active search mode, and content match results
 * for changed resources in the Source Control view.
 */
export class SCMResourceSearchModel extends Disposable implements ISCMResourceSearchService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeState = this._register(new Emitter<ISCMProvider>());
	readonly onDidChangeState: Event<ISCMProvider> = this._onDidChangeState.event;

	private readonly _onDidChangeFilter = this._register(new Emitter<ISCMProvider>());
	readonly onDidChangeFilter: Event<ISCMProvider> = this._onDidChangeFilter.event;

	private readonly entries = new Map<ISCMProvider, IRepositorySearchEntry>();
	private readonly trackedModelDisposables = this._register(new DisposableMap<string, IDisposable>());

	constructor(
		@ITextFileService private readonly textFileService: ITextFileService,
		@IModelService private readonly modelService: IModelService,
		@ILabelService private readonly labelService: ILabelService,
		@ISCMService scmService: ISCMService
	) {
		super();

		this._register(scmService.onDidRemoveRepository(repository => {
			this.deleteEntry(repository.provider);
		}));
		this._register(this.modelService.onModelAdded(model => {
			this.onDidAddOrRemoveModel(model.uri, true);
		}));
		this._register(this.modelService.onModelRemoved(model => {
			this.trackedModelDisposables.deleteAndDispose(model.uri.toString());
			this.onDidAddOrRemoveModel(model.uri, false);
		}));
	}

	private getOrCreateEntry(repository: ISCMRepository): IRepositorySearchEntry {
		const provider = repository.provider;
		let entry = this.entries.get(provider);
		if (!entry) {
			entry = {
				repository,
				value: '',
				mode: SCMResourceSearchMode.Path,
				isSearching: false,
				matchesByUri: undefined,
				matchElementsCache: new WeakMap(),
				cts: undefined,
				delayer: new Delayer<void>(CONTENT_SEARCH_DEBOUNCE_MS)
			};
			this.entries.set(provider, entry);
		} else {
			entry.repository = repository;
		}
		return entry;
	}

	private deleteEntry(provider: ISCMProvider): void {
		const entry = this.entries.get(provider);
		if (!entry) {
			return;
		}
		this.cancelSearch(entry);
		entry.delayer.dispose();
		this.entries.delete(provider);
		this.updateModelSubscriptions();
	}

	private updateModelSubscriptions(): void {
		const activeUris = new Map<string, URI>();
		for (const entry of this.entries.values()) {
			if (entry.mode !== SCMResourceSearchMode.Content || entry.value.length === 0) {
				continue;
			}
			for (const group of entry.repository.provider.groups) {
				for (const resource of group.resources) {
					const key = resource.sourceUri.toString();
					if (!activeUris.has(key)) {
						activeUris.set(key, resource.sourceUri);
					}
				}
			}
		}

		for (const key of [...this.trackedModelDisposables.keys()]) {
			if (!activeUris.has(key)) {
				this.trackedModelDisposables.deleteAndDispose(key);
			}
		}

		for (const [key, uri] of activeUris) {
			if (this.trackedModelDisposables.has(key)) {
				continue;
			}
			const model = this.modelService.getModel(uri);
			if (model) {
				this.trackedModelDisposables.set(key, model.onDidChangeContent(() => {
					this.onDidChangeModelContent(key);
				}));
			}
		}
	}

	private onDidChangeModelContent(uriKey: string): void {
		for (const entry of this.entries.values()) {
			if (entry.mode !== SCMResourceSearchMode.Content || entry.value.length === 0) {
				continue;
			}
			if (this.entryContainsUri(entry, uriKey)) {
				this.refreshContentSearch(entry.repository);
			}
		}
	}

	private onDidAddOrRemoveModel(uri: URI, added: boolean): void {
		if (added) {
			this.updateModelSubscriptions();
		}
		this.onDidChangeModelContent(uri.toString());
	}

	private entryContainsUri(entry: IRepositorySearchEntry, uriKey: string): boolean {
		for (const group of entry.repository.provider.groups) {
			for (const resource of group.resources) {
				if (resource.sourceUri.toString() === uriKey) {
					return true;
				}
			}
		}
		return false;
	}

	private cancelSearch(entry: IRepositorySearchEntry): void {
		entry.delayer.cancel();
		if (entry.cts) {
			entry.cts.cancel();
			entry.cts.dispose();
			entry.cts = undefined;
		}
	}

	getState(provider: ISCMProvider): ISCMResourceSearchState {
		const entry = this.entries.get(provider);
		if (!entry) {
			return getDefaultState();
		}
		return {
			value: entry.value,
			mode: entry.mode,
			isSearching: entry.isSearching
		};
	}

	hasSearchQuery(provider: ISCMProvider): boolean {
		const entry = this.entries.get(provider);
		return entry !== undefined && entry.value.length > 0;
	}

	isFiltering(provider: ISCMProvider): boolean {
		const entry = this.entries.get(provider);
		if (!entry) {
			return false;
		}
		return entry.mode === SCMResourceSearchMode.Path
			? entry.value.trim().length > 0
			: entry.value.length > 0;
	}

	setQuery(repository: ISCMRepository, value: string): void {
		const provider = repository.provider;
		const entry = this.getOrCreateEntry(repository);
		entry.value = value;
		this.cancelSearch(entry);

		if (value.length === 0) {
			entry.matchesByUri = undefined;
			entry.matchElementsCache = new WeakMap();
			entry.isSearching = false;
			this.updateModelSubscriptions();
			this._onDidChangeState.fire(provider);
			this._onDidChangeFilter.fire(provider);
			return;
		}

		if (entry.mode === SCMResourceSearchMode.Path) {
			entry.matchesByUri = undefined;
			entry.matchElementsCache = new WeakMap();
			entry.isSearching = false;
			this.updateModelSubscriptions();
			this._onDidChangeState.fire(provider);
			this._onDidChangeFilter.fire(provider);
			return;
		}

		entry.isSearching = true;
		this.updateModelSubscriptions();
		this._onDidChangeState.fire(provider);
		entry.delayer.trigger(() => this.runContentSearch(repository, entry, value)).catch(err => {
			if (!isCancellationError(err)) {
				onUnexpectedError(err);
			}
		});
	}

	setMode(repository: ISCMRepository, mode: SCMResourceSearchMode): void {
		const provider = repository.provider;
		const entry = this.getOrCreateEntry(repository);
		if (entry.mode === mode) {
			return;
		}

		entry.mode = mode;
		this.cancelSearch(entry);

		if (entry.value.length === 0) {
			entry.matchesByUri = undefined;
			entry.matchElementsCache = new WeakMap();
			entry.isSearching = false;
			this.updateModelSubscriptions();
			this._onDidChangeState.fire(provider);
			return;
		}

		if (mode === SCMResourceSearchMode.Path) {
			entry.matchesByUri = undefined;
			entry.matchElementsCache = new WeakMap();
			entry.isSearching = false;
			this.updateModelSubscriptions();
			this._onDidChangeState.fire(provider);
			this._onDidChangeFilter.fire(provider);
			return;
		}

		entry.matchesByUri = undefined;
		entry.matchElementsCache = new WeakMap();
		entry.isSearching = true;
		this.updateModelSubscriptions();
		this._onDidChangeState.fire(provider);
		void this.runContentSearch(repository, entry, entry.value);
	}

	refreshContentSearch(repository: ISCMRepository): void {
		const entry = this.entries.get(repository.provider);
		if (!entry || entry.mode !== SCMResourceSearchMode.Content || entry.value.length === 0) {
			return;
		}

		entry.repository = repository;
		this.cancelSearch(entry);
		entry.isSearching = true;
		this.updateModelSubscriptions();
		this._onDidChangeState.fire(repository.provider);
		entry.delayer.trigger(() => this.runContentSearch(repository, entry, entry.value)).catch(err => {
			if (!isCancellationError(err)) {
				onUnexpectedError(err);
			}
		});
	}

	/**
	 * Called when the Source Control view is hidden (e.g. switching to another sidebar tab).
	 * Preserves both query and mode if the field is non-empty; resets mode to default Path if empty.
	 */
	onDidHideView(): void {
		for (const [provider, entry] of this.entries) {
			const wasSearching = entry.isSearching;
			this.cancelSearch(entry);
			entry.isSearching = false;

			if (entry.value.length === 0 && entry.mode !== SCMResourceSearchMode.Path) {
				entry.mode = SCMResourceSearchMode.Path;
				this._onDidChangeState.fire(provider);
			} else if (wasSearching) {
				this._onDidChangeState.fire(provider);
			}
		}
		this.updateModelSubscriptions();
	}

	matchesResource(resource: ISCMResource): boolean {
		const provider = resource.resourceGroup.provider;
		const entry = this.entries.get(provider);
		if (!entry || !this.isFiltering(provider)) {
			return true;
		}

		if (entry.mode === SCMResourceSearchMode.Path) {
			const query = entry.value.trim().toLowerCase().replace(/\\/g, '/');
			const fileName = basename(resource.sourceUri).toLowerCase();
			const relativeLabel = this.labelService.getUriLabel(resource.sourceUri, { relative: true }).toLowerCase().replace(/\\/g, '/');
			const uriPath = resource.sourceUri.path.toLowerCase();
			return fileName.includes(query) || relativeLabel.includes(query) || uriPath.includes(query);
		}

		if (entry.matchesByUri === undefined) {
			return true;
		}

		return entry.matchesByUri.has(resource.sourceUri.toString());
	}

	isContentSearchActive(provider: ISCMProvider): boolean {
		const entry = this.entries.get(provider);
		return entry !== undefined && entry.mode === SCMResourceSearchMode.Content && entry.value.length > 0 && entry.matchesByUri !== undefined;
	}

	hasAnyActiveContentSearch(): boolean {
		for (const provider of this.entries.keys()) {
			if (this.isContentSearchActive(provider)) {
				return true;
			}
		}
		return false;
	}

	hasResourceMatches(resource: ISCMResource): boolean {
		const provider = resource.resourceGroup.provider;
		if (!this.isContentSearchActive(provider)) {
			return false;
		}
		const entry = this.entries.get(provider);
		return (entry?.matchesByUri?.get(resource.sourceUri.toString())?.length ?? 0) > 0;
	}

	getResourceMatchElements(resource: ISCMResource): readonly ISCMResourceSearchMatchElement[] {
		const group = resource.resourceGroup;
		const provider = group.provider;
		if (!this.isContentSearchActive(provider)) {
			return [];
		}

		const entry = this.entries.get(provider);
		if (!entry?.matchesByUri) {
			return [];
		}

		const cached = entry.matchElementsCache.get(resource);
		if (cached) {
			return cached;
		}

		const matches = entry.matchesByUri.get(resource.sourceUri.toString());
		if (!matches || matches.length === 0) {
			return [];
		}

		const resourceKey = resource.sourceUri.toString();
		const elements: ISCMResourceSearchMatchElement[] = matches.map((m, index) => ({
			type: 'resourceSearchMatch',
			id: `${SCM_RESOURCE_SEARCH_MATCH_ID_PREFIX}${provider.id}/${group.id}/${resourceKey}:${m.lineNumber}:${m.startColumn}:${index}`,
			resource,
			lineNumber: m.lineNumber,
			startColumn: m.startColumn,
			endColumn: m.endColumn,
			previewBefore: m.previewBefore,
			previewMatch: m.previewMatch,
			previewAfter: m.previewAfter,
			fullLine: m.fullLine,
			order: index
		}));

		entry.matchElementsCache.set(resource, elements);
		return elements;
	}

	getMatchingResourceCount(group: ISCMResourceGroup): number {
		if (!this.isFiltering(group.provider)) {
			return group.resources.length;
		}

		let count = 0;
		for (const resource of group.resources) {
			if (this.matchesResource(resource)) {
				count++;
			}
		}
		return count;
	}

	private async runContentSearch(repository: ISCMRepository, entry: IRepositorySearchEntry, query: string): Promise<void> {
		if (entry.cts) {
			entry.cts.cancel();
			entry.cts.dispose();
		}

		const cts = new CancellationTokenSource();
		entry.cts = cts;
		const token = cts.token;
		const lowerQuery = query.toLowerCase();

		const uniqueUris = new Map<string, URI>();
		for (const group of repository.provider.groups) {
			for (const resource of group.resources) {
				const key = resource.sourceUri.toString();
				if (!uniqueUris.has(key)) {
					uniqueUris.set(key, resource.sourceUri);
				}
			}
		}
		this.updateModelSubscriptions();

		const matchesByUri = new Map<string, ISCMContentMatch[]>();
		const limiter = new Limiter<void>(CONTENT_SEARCH_CONCURRENCY);

		try {
			const tasks: Promise<void>[] = [];
			for (const [key, uri] of uniqueUris) {
				tasks.push(limiter.queue(async () => {
					if (token.isCancellationRequested) {
						return;
					}

					const model = this.modelService.getModel(uri);
					if (model) {
						const matches = model.findMatches(query, false, false, false, null, false, CONTENT_SEARCH_MAX_MATCHES_PER_FILE);
						if (matches.length > 0) {
							const fileMatches: ISCMContentMatch[] = [];
							for (const m of matches) {
								const lineNumber = m.range.startLineNumber;
								const startColumn = m.range.startColumn;
								const endColumn = m.range.endLineNumber === lineNumber ? m.range.endColumn : model.getLineMaxColumn(lineNumber);
								const lineText = model.getLineContent(lineNumber);
								fileMatches.push({
									lineNumber,
									startColumn,
									endColumn,
									...buildLinePreview(lineText, startColumn - 1, endColumn - 1)
								});
							}
							matchesByUri.set(key, fileMatches);
						}
						return;
					}

					try {
						const content = await this.textFileService.read(uri, {
							acceptTextOnly: true,
							limits: { size: CONTENT_SEARCH_MAX_FILE_SIZE }
						});
						if (token.isCancellationRequested) {
							return;
						}
						const lines = content.value.split(/\r\n|\r|\n/);
						const fileMatches: ISCMContentMatch[] = [];
						const advance = Math.max(1, lowerQuery.length);
						for (let lineIndex = 0; lineIndex < lines.length && fileMatches.length < CONTENT_SEARCH_MAX_MATCHES_PER_FILE; lineIndex++) {
							const lineText = lines[lineIndex];
							const lowerLine = lineText.toLowerCase();
							let fromIndex = 0;
							while (fileMatches.length < CONTENT_SEARCH_MAX_MATCHES_PER_FILE) {
								const idx = lowerLine.indexOf(lowerQuery, fromIndex);
								if (idx === -1) {
									break;
								}
								const matchEnd = Math.min(lineText.length, idx + query.length);
								fileMatches.push({
									lineNumber: lineIndex + 1,
									startColumn: idx + 1,
									endColumn: matchEnd + 1,
									...buildLinePreview(lineText, idx, matchEnd)
								});
								fromIndex = idx + advance;
							}
						}
						if (fileMatches.length > 0) {
							matchesByUri.set(key, fileMatches);
						}
					} catch {
						// Ignore unreadable, deleted, or oversized changed files
					}
				}));
			}

			await Promise.all(tasks);
		} finally {
			limiter.dispose();
			if (entry.cts === cts) {
				cts.dispose();
				entry.cts = undefined;
			}
		}

		if (!token.isCancellationRequested && this.entries.get(repository.provider) === entry && entry.mode === SCMResourceSearchMode.Content && entry.value === query) {
			entry.matchesByUri = matchesByUri;
			entry.matchElementsCache = new WeakMap();
			entry.isSearching = false;
			this._onDidChangeState.fire(repository.provider);
			this._onDidChangeFilter.fire(repository.provider);
		}
	}

	override dispose(): void {
		for (const entry of this.entries.values()) {
			this.cancelSearch(entry);
			entry.delayer.dispose();
		}
		this.entries.clear();
		super.dispose();
	}
}

/**
 * Search input widget with two mutually exclusive 1:1 icon-only mode buttons
 * and a liquid gooey flow animation when switching modes.
 */
export class SCMResourceSearchWidget extends Disposable {

	private readonly inputElement: HTMLInputElement;
	private readonly clearButton: HTMLButtonElement;
	private readonly modeSwitchElement: HTMLElement;
	private readonly liquidLayer: HTMLElement;
	private readonly liquidFilterId: string;
	private readonly pathButton: HTMLButtonElement;
	private readonly contentButton: HTMLButtonElement;

	private repository: ISCMRepository | undefined;
	private currentMode: SCMResourceSearchMode = SCMResourceSearchMode.Path;
	private lastAnnouncedKey: string | undefined;
	private readonly repositoryDisposables = this._register(new DisposableStore());

	constructor(
		container: HTMLElement,
		@ISCMResourceSearchService private readonly searchModel: ISCMResourceSearchService,
		@IHoverService hoverService: IHoverService
	) {
		super();

		const searchBox = append(container, $('.scm-search-box'));

		this.inputElement = append(searchBox, $('input.scm-search-input', {
			type: 'text',
			spellcheck: 'false',
			'aria-label': localize('scmSearchInputAriaLabel', "Search Source Control Changes"),
			placeholder: this.getPlaceholder(SCMResourceSearchMode.Path)
		})) as HTMLInputElement;

		const clearTitle = localize('scmSearchClearTitle', "Clear Search");
		this.clearButton = append(searchBox, $('button.scm-search-clear-button.hidden', {
			type: 'button',
			'aria-label': clearTitle
		})) as HTMLButtonElement;
		append(this.clearButton, $(ThemeIcon.asCSSSelector(Codicon.close)));
		this._register(hoverService.setupDelayedHover(this.clearButton, { content: clearTitle, style: HoverStyle.Pointer }, { groupId: 'scm-resource-search-mode' }));

		this.modeSwitchElement = append(searchBox, $('.scm-search-mode-switch.mode-path', {
			role: 'radiogroup',
			'aria-label': localize('scmSearchMode', "Search Mode")
		}));

		// Hidden SVG goo filter for liquid / Venom flow transition between active buttons
		this.liquidFilterId = `scm-search-liquid-goo-${++nextLiquidFilterId}`;
		const doc = getWindow(container).document;
		const svg = doc.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('class', 'scm-search-liquid-svg');
		svg.setAttribute('width', '0');
		svg.setAttribute('height', '0');
		svg.setAttribute('aria-hidden', 'true');

		const defs = doc.createElementNS(SVG_NS, 'defs');
		const filter = doc.createElementNS(SVG_NS, 'filter');
		filter.setAttribute('id', this.liquidFilterId);
		filter.setAttribute('color-interpolation-filters', 'sRGB');
		filter.setAttribute('x', '-25%');
		filter.setAttribute('y', '-25%');
		filter.setAttribute('width', '150%');
		filter.setAttribute('height', '150%');

		const blur = doc.createElementNS(SVG_NS, 'feGaussianBlur');
		blur.setAttribute('in', 'SourceGraphic');
		blur.setAttribute('stdDeviation', '2.6');
		blur.setAttribute('result', 'blur');

		const colorMatrix = doc.createElementNS(SVG_NS, 'feColorMatrix');
		colorMatrix.setAttribute('in', 'blur');
		colorMatrix.setAttribute('mode', 'matrix');
		colorMatrix.setAttribute('values', '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -8');
		colorMatrix.setAttribute('result', 'goo');

		filter.appendChild(blur);
		filter.appendChild(colorMatrix);
		defs.appendChild(filter);
		svg.appendChild(defs);
		this.modeSwitchElement.appendChild(svg);

		this.liquidLayer = append(this.modeSwitchElement, $('.scm-search-liquid-layer', { 'aria-hidden': 'true' }));
		append(this.liquidLayer, $('span.scm-search-liquid-blob.scm-search-liquid-main'));
		append(this.liquidLayer, $('span.scm-search-liquid-blob.scm-search-liquid-trail'));
		append(this.liquidLayer, $('span.scm-search-liquid-blob.scm-search-liquid-tendril'));

		const pathTitle = localize('scmSearchByPathTitle', "Search by File Name, Folder, or Path");
		this.pathButton = append(this.modeSwitchElement, $('button.scm-search-mode-button.scm-search-mode-path.active', {
			type: 'button',
			role: 'radio',
			'aria-checked': 'true',
			'aria-label': pathTitle,
			tabindex: '0'
		})) as HTMLButtonElement;
		append(this.pathButton, $(ThemeIcon.asCSSSelector(Codicon.file)));

		const contentTitle = localize('scmSearchByContentTitle', "Search by String in Changed Files");
		this.contentButton = append(this.modeSwitchElement, $('button.scm-search-mode-button.scm-search-mode-content', {
			type: 'button',
			role: 'radio',
			'aria-checked': 'false',
			'aria-label': contentTitle,
			tabindex: '-1'
		})) as HTMLButtonElement;
		append(this.contentButton, $(ThemeIcon.asCSSSelector(Codicon.search)));

		this._register(hoverService.setupDelayedHover(this.pathButton, { content: pathTitle, style: HoverStyle.Pointer }, { groupId: 'scm-resource-search-mode' }));
		this._register(hoverService.setupDelayedHover(this.contentButton, { content: contentTitle, style: HoverStyle.Pointer }, { groupId: 'scm-resource-search-mode' }));

		this._register(addDisposableListener(this.inputElement, 'input', () => {
			if (this.repository) {
				this.searchModel.setQuery(this.repository, this.inputElement.value);
			}
		}));

		this._register(addDisposableListener(this.clearButton, 'mousedown', (e: MouseEvent) => {
			EventHelper.stop(e, false);
		}));

		this._register(addDisposableListener(this.clearButton, 'click', (e: MouseEvent) => {
			EventHelper.stop(e, false);
			this.inputElement.value = '';
			if (this.repository) {
				this.searchModel.setQuery(this.repository, '');
			}
			this.inputElement.focus();
		}));

		this._register(addStandardDisposableListener(this.clearButton, EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.Enter) || e.equals(KeyCode.Space)) {
				e.stopPropagation();
			}
		}));

		this._register(addStandardDisposableListener(this.inputElement, EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.Escape) && this.inputElement.value.length > 0 && this.repository) {
				e.preventDefault();
				e.stopPropagation();
				this.inputElement.value = '';
				this.searchModel.setQuery(this.repository, '');
			}
		}));

		this._register(addDisposableListener(this.modeSwitchElement, 'mousedown', (e: MouseEvent) => {
			EventHelper.stop(e, false);
		}));

		this._register(addDisposableListener(this.modeSwitchElement, 'click', (e: MouseEvent) => {
			EventHelper.stop(e, false);
		}));

		this._register(addDisposableListener(this.pathButton, 'click', () => {
			this.selectMode(SCMResourceSearchMode.Path);
		}));

		this._register(addDisposableListener(this.contentButton, 'click', () => {
			this.selectMode(SCMResourceSearchMode.Content);
		}));

		this._register(addStandardDisposableListener(this.modeSwitchElement, EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.LeftArrow) || e.equals(KeyCode.UpArrow)) {
				e.preventDefault();
				e.stopPropagation();
				this.selectMode(SCMResourceSearchMode.Path);
				this.pathButton.focus();
			} else if (e.equals(KeyCode.RightArrow) || e.equals(KeyCode.DownArrow)) {
				e.preventDefault();
				e.stopPropagation();
				this.selectMode(SCMResourceSearchMode.Content);
				this.contentButton.focus();
			} else if (e.equals(KeyCode.Enter) || e.equals(KeyCode.Space)) {
				e.stopPropagation();
			}
		}));

		this._register(addDisposableListener(this.liquidLayer, 'animationend', (e: AnimationEvent) => {
			if (isHTMLElement(e.target) && e.target.classList.contains('scm-search-liquid-tendril')) {
				this.modeSwitchElement.classList.remove('animate-left', 'animate-right');
				this.liquidLayer.style.filter = '';
			}
		}));
	}

	private getPlaceholder(mode: SCMResourceSearchMode): string {
		return mode === SCMResourceSearchMode.Path
			? localize('scmSearchByPathPlaceholder', "Search by file name, folder, or path")
			: localize('scmSearchByContentPlaceholder', "Search by string in changed files");
	}

	private selectMode(mode: SCMResourceSearchMode): void {
		if (!this.repository || this.currentMode === mode) {
			return;
		}

		const animationClass = mode === SCMResourceSearchMode.Content ? 'animate-right' : 'animate-left';
		this.triggerLiquidAnimation(animationClass);
		this.searchModel.setMode(this.repository, mode);
	}

	private triggerLiquidAnimation(animationClass: 'animate-left' | 'animate-right'): void {
		this.modeSwitchElement.classList.remove('animate-left', 'animate-right');
		this.liquidLayer.style.filter = `url(#${this.liquidFilterId})`;
		// Force reflow so rapid toggling interrupts and restarts the liquid transition cleanly
		void this.modeSwitchElement.offsetWidth;
		this.modeSwitchElement.classList.add(animationClass);
	}

	setRepository(repository: ISCMRepository): void {
		if (this.repository === repository) {
			this.syncState(this.searchModel.getState(repository.provider));
			return;
		}

		this.repository = repository;
		this.lastAnnouncedKey = undefined;
		this.repositoryDisposables.clear();
		this.modeSwitchElement.classList.remove('animate-left', 'animate-right');
		this.liquidLayer.style.filter = '';

		this.repositoryDisposables.add(this.searchModel.onDidChangeState(provider => {
			if (this.repository?.provider === provider) {
				this.syncState(this.searchModel.getState(provider));
			}
		}));
		this.repositoryDisposables.add(this.searchModel.onDidChangeFilter(provider => {
			if (this.repository?.provider === provider) {
				this.announceSearchResults(provider);
			}
		}));

		this.syncState(this.searchModel.getState(repository.provider));
	}

	private announceSearchResults(provider: ISCMProvider): void {
		if (!this.searchModel.isFiltering(provider)) {
			this.lastAnnouncedKey = undefined;
			return;
		}

		const state = this.searchModel.getState(provider);
		if (state.isSearching) {
			return;
		}

		let matchingCount = 0;
		for (const group of provider.groups) {
			matchingCount += this.searchModel.getMatchingResourceCount(group);
		}

		const key = `${state.mode}:${state.value}:${matchingCount}`;
		if (key === this.lastAnnouncedKey) {
			return;
		}

		this.lastAnnouncedKey = key;
		if (matchingCount === 0) {
			aria.status(localize('scmSearchNoResults', "No matching changed files found."));
		} else if (matchingCount === 1) {
			aria.status(localize('scmSearchOneResult', "1 matching changed file found."));
		} else {
			aria.status(localize('scmSearchMultipleResults', "{0} matching changed files found.", matchingCount));
		}
	}

	private syncState(state: ISCMResourceSearchState): void {
		this.currentMode = state.mode;

		if (this.inputElement.value !== state.value) {
			this.inputElement.value = state.value;
		}

		this.inputElement.placeholder = this.getPlaceholder(state.mode);
		this.inputElement.parentElement?.classList.toggle('searching', state.isSearching);
		this.clearButton.classList.toggle('hidden', state.value.length === 0);

		const isPath = state.mode === SCMResourceSearchMode.Path;
		this.modeSwitchElement.classList.toggle('mode-path', isPath);
		this.modeSwitchElement.classList.toggle('mode-content', !isPath);

		this.pathButton.classList.toggle('active', isPath);
		this.pathButton.setAttribute('aria-checked', String(isPath));
		this.pathButton.setAttribute('tabindex', isPath ? '0' : '-1');

		this.contentButton.classList.toggle('active', !isPath);
		this.contentButton.setAttribute('aria-checked', String(!isPath));
		this.contentButton.setAttribute('tabindex', !isPath ? '0' : '-1');
	}

	hasFocus(): boolean {
		return isActiveElement(this.inputElement);
	}

	focus(): void {
		if (!this.hasFocus()) {
			this.inputElement.focus();
		}
	}
}
