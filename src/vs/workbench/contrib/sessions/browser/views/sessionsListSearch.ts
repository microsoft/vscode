/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { AbstractFindController, IFindFilter } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ObjectTree } from '../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeNode, TreeFilterResult, TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { Event } from '../../../../../base/common/event.js';
import { FuzzyScore, IMatch } from '../../../../../base/common/filters.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { autorun, disposableObservableValue } from '../../../../../base/common/observable.js';
import { nextCharLength } from '../../../../../base/common/strings.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultFindWidgetStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { getGitHubPullRequestRefs, IChat, ISession, SessionArtifactKind } from '../../../../services/sessions/common/session.js';
import { ISessionComparisonService } from '../../common/sessionComparison.js';
import { SessionSearchModel } from '../../common/sessionSearch.js';
import type { ISessionSearchResult } from '../../common/sessionsProvider.js';
import { ISessionGroupsService } from '../sessionGroupsService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { IPendingSessionItem, isPendingSessionItem } from './pendingSessions.js';
import { ISessionChatItem, isSessionChatItem, isSessionGroupItem, isSessionItem, isSessionSection, SessionListItem } from './sessionsListCommon.js';
import { getChatTitle, getSessionRepository } from './sessionsListHelpers.js';
import { getSessionListItemId, ISessionsListModelInput, ISessionsListSearchContext } from './sessionsListModel.js';

/**
 * Text of a session that a search matches besides its title and the titles of its chats:
 * - `folder`: the label of its workspace or the name of one of its folders
 * - `repository`: the GitHub repository of its first folder, as `owner/name`
 * - `group`: the name of a custom group or comparison whose header the session's row is under
 * - `branch`: a Git branch the session works on
 * - `pullRequest`: a pull request's number and title
 * - `host`: the remote host the session runs on
 */
type SessionSearchFieldKind = 'folder' | 'repository' | 'group' | 'branch' | 'pullRequest' | 'host';

/**
 * The fields a search hint can name: group headers always show the names of the groups a row is in. A `message` hint
 * shows an excerpt of a chat message that a host's session search matched.
 */
type SessionSearchHintKind = Exclude<SessionSearchFieldKind, 'group'> | 'message';

export interface ISessionSearchField {
	readonly kind: SessionSearchFieldKind;
	readonly text: string;
}

/** The text of a session that searching the Sessions list matches. */
export interface ISessionSearchDocument {
	/** The title the session's row shows. */
	readonly title: string;
	/** The titles of the chats the session's row lists. */
	readonly chatTitles: readonly string[];
	/** The rest of its text. A hint names the first field that contains a word. */
	readonly fields: readonly ISessionSearchField[];
}

/** A field the session matched a word in, which neither its title, chat titles, row, nor section headers show. */
export interface ISessionSearchHint {
	readonly kind: SessionSearchHintKind;
	readonly text: string;
	readonly matches: readonly IMatch[];
}

/** A word of the query that only a session's fields contain, and those fields. */
interface ISessionSearchFieldWord {
	readonly word: string;
	readonly fields: readonly ISessionSearchField[];
}

interface ISessionSearchMatch {
	/** The words of the query. */
	readonly words: readonly string[];
	/** The occurrences of the query's words in the title. */
	readonly titleMatches: readonly IMatch[];
	/** Whether a word is missing from the title, so that the session matched through its other text. */
	readonly matchesBeyondTitle: boolean;
	/** The words that neither the title nor a chat title contains. */
	readonly fieldWords: readonly ISessionSearchFieldWord[];
	/** Why a host's search matched the session, such as a message, when its own text does not match. */
	readonly hint?: ISessionSearchHint;
}

const COMBINING_DIACRITICAL_MARKS = /[\u0300-\u036f]/g;
/** Greek final sigma, which case folding maps to sigma; lowercasing a lone capital sigma (U+03A3) can only produce the latter. */
const GREEK_FINAL_SIGMA = /\u03c2/g;
const ASCII_TEXT = /^[\x00-\x7f]*$/;

interface IFoldedSearchText {
	readonly folded: string;
	/** For each folded character, where the character of the text it comes from starts. */
	readonly starts: readonly number[];
	/** For each folded character, where the character of the text it comes from ends. */
	readonly ends: readonly number[];
}

/**
 * Folds a text for searching one user-perceived character at a time: drops the accents of Latin, Greek, and Cyrillic
 * letters in composed and decomposed form alike, keeps the characters of other scripts whole, and folds case.
 */
function foldSearchTextWithOffsets(text: string): IFoldedSearchText {
	let folded = '';
	const starts: number[] = [];
	const ends: number[] = [];
	for (let start = 0; start < text.length;) {
		const end = start + Math.max(1, nextCharLength(text, start));
		const character = text.substring(start, end).normalize('NFD').replace(COMBINING_DIACRITICAL_MARKS, '').normalize('NFC').toLowerCase().replace(GREEK_FINAL_SIGMA, '\u03c3');
		for (let index = 0; index < character.length; index++) {
			starts.push(start);
			ends.push(end);
		}
		folded += character;
		start = end;
	}
	return { folded, starts, ends };
}

const foldedSearchTexts = new LRUCache<string, string>(10000);

/** Folds a text for searching, see {@link foldSearchTextWithOffsets}. */
function foldSearchText(text: string): string {
	if (ASCII_TEXT.test(text)) {
		return text.toLowerCase();
	}
	let folded = foldedSearchTexts.get(text);
	if (folded === undefined) {
		folded = foldSearchTextWithOffsets(text).folded;
		foldedSearchTexts.set(text, folded);
	}
	return folded;
}

/**
 * The words that searching the Sessions list for a pattern looks for. A result contains every word, in any order,
 * ignoring case and accents.
 */
export class SessionsListSearchQuery {

	static readonly empty = new SessionsListSearchQuery('');

	readonly words: readonly string[];

	constructor(pattern: string) {
		// A word of only accents folds to nothing.
		this.words = [...new Set(pattern.split(/\s+/).map(word => foldSearchText(word)).filter(word => word.length > 0))];
	}

	get isEmpty(): boolean {
		return this.words.length === 0;
	}
}

/** The occurrences in `text` of `words`, which are folded for searching, sorted and merged. */
export function findSearchWords(words: readonly string[], text: string): IMatch[] {
	const offsets = ASCII_TEXT.test(text) ? undefined : foldSearchTextWithOffsets(text);
	const folded = offsets?.folded ?? text.toLowerCase();
	const matches: IMatch[] = [];
	for (const word of words) {
		if (!word) {
			continue;
		}
		for (let start = folded.indexOf(word); start !== -1; start = folded.indexOf(word, start + word.length)) {
			const last = start + word.length - 1;
			matches.push(offsets ? { start: offsets.starts[start], end: offsets.ends[last] } : { start, end: last + 1 });
		}
	}
	matches.sort((a, b) => a.start - b.start);
	const merged: IMatch[] = [];
	for (const match of matches) {
		const last = merged.at(-1);
		if (last && match.start <= last.end) {
			merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, match.end) };
		} else {
			merged.push(match);
		}
	}
	return merged;
}

function isHintField(kind: SessionSearchFieldKind): kind is Exclude<SessionSearchFieldKind, 'group'> {
	return kind !== 'group';
}

/** Matches a session against a query with words, or returns `undefined` when its text lacks one of them. */
export function matchSessionSearch(query: SessionsListSearchQuery, document: ISessionSearchDocument): ISessionSearchMatch | undefined {
	const title = foldSearchText(document.title);
	let chatTitles: readonly string[] | undefined;
	let fields: readonly string[] | undefined;
	const fieldWords: ISessionSearchFieldWord[] = [];
	let matchesBeyondTitle = false;
	for (const word of query.words) {
		if (title.includes(word)) {
			continue;
		}
		matchesBeyondTitle = true;
		chatTitles ??= document.chatTitles.map(chatTitle => foldSearchText(chatTitle));
		if (chatTitles.some(chatTitle => chatTitle.includes(word))) {
			continue;
		}
		fields ??= document.fields.map(field => foldSearchText(field.text));
		const matchingFields = document.fields.filter((_field, index) => fields![index].includes(word));
		if (matchingFields.length === 0) {
			return undefined;
		}
		fieldWords.push({ word, fields: matchingFields });
	}
	return {
		words: query.words,
		titleMatches: findSearchWords(query.words, document.title),
		matchesBeyondTitle,
		fieldWords,
	};
}

/**
 * Explains why a session matched when a word of the query is in neither its title, its chat titles, nor `shownTexts`,
 * the other texts that its row and the section headers above it show: names the first field that contains such a word.
 */
export function getSessionSearchHint(match: ISessionSearchMatch, shownTexts: readonly string[]): ISessionSearchHint | undefined {
	if (match.hint) {
		return match.hint;
	}
	let shown: readonly string[] | undefined;
	for (const { word, fields } of match.fieldWords) {
		shown ??= shownTexts.map(text => foldSearchText(text));
		if (shown.some(text => text.includes(word))) {
			continue;
		}
		for (const field of fields) {
			if (isHintField(field.kind)) {
				return { kind: field.kind, text: field.text, matches: findSearchWords(match.words, field.text) };
			}
		}
	}
	return undefined;
}

/**
 * The tree filter data of a search result: its highlighted characters as the positions of a {@link FuzzyScore},
 * which rows render with `createMatches`.
 */
export function toSearchFilterData(matches: readonly IMatch[]): FuzzyScore {
	const score: FuzzyScore = [0, 0];
	// `createMatches` reads positions from the end.
	for (let index = matches.length - 1; index >= 0; index--) {
		for (let position = matches[index].end - 1; position >= matches[index].start; position--) {
			score.push(position);
		}
	}
	return score;
}

/** The pull requests of a session, as `#number` followed by the title when it is known. */
function getSessionPullRequestSearchTexts(session: ISession): string[] {
	// Pull request numbers are only unique within a repository.
	const pullRequests = new Map<string, { readonly number: number; readonly title: string | undefined }>();
	const add = (owner: string, repo: string, number: number, title: string | undefined) => {
		const key = `${owner}/${repo}#${number}`.toLowerCase();
		pullRequests.set(key, { number, title: pullRequests.get(key)?.title ?? title });
	};
	for (const folder of session.workspace.get()?.folders ?? []) {
		for (const pullRequest of getGitHubPullRequestRefs(folder.gitRepository?.gitHubInfo.get())) {
			add(pullRequest.owner, pullRequest.repo, pullRequest.number, pullRequest.title);
		}
	}
	for (const artifact of session.artifacts?.get() ?? []) {
		const pullRequest = artifact.kind === SessionArtifactKind.PullRequest && artifact.isGitHub !== false && artifact.link
			? parseGitHubPullRequestUrl(artifact.link.toString(true))
			: undefined;
		if (pullRequest) {
			add(pullRequest.owner, pullRequest.repo, pullRequest.number, undefined);
		}
	}
	return [...pullRequests.values()].map(({ number, title }) => title ? `#${number} ${title}` : `#${number}`);
}

interface ISessionsListSearchRows {
	getContext(): ISessionsListSearchContext;
	getChats(session: ISession): readonly IChat[];
	getComparisonAttemptLabel(session: ISession, chat: IChat | undefined, labels: ReadonlyMap<string, string>): string | undefined;
	getGroupId(session: ISession, context: ISessionsListSearchContext): string | undefined;
	getSectionParentId(sectionId: string): string | undefined;
}

/** The model, tree filter, row hints and result counts share one match per row and render. */
export class SessionsListSearchFilter implements IFindFilter<SessionListItem> {

	private query = SessionsListSearchQuery.empty;
	/** The match of each session and standalone chat that the current query has matched, or `null` for a mismatch. */
	private readonly matches = new Map<ISession | ISessionChatItem | IPendingSessionItem, ISessionSearchMatch | null>();
	private hostResults: ReadonlyMap<string, ISessionSearchResult> = new Map();

	constructor(
		private readonly rows: ISessionsListSearchRows,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@ISessionComparisonService private readonly comparisonService: ISessionComparisonService,
	) { }

	private getDocument(element: ISession | ISessionChatItem | IPendingSessionItem, context: ISessionsListSearchContext): ISessionSearchDocument {
		if (isPendingSessionItem(element)) {
			return {
				title: element.title,
				chatTitles: [element.description],
				fields: element.folderUri ? [{ kind: 'folder', text: element.folderUri.path }] : [],
			};
		}
		const session = isSessionChatItem(element) ? element.session : element;
		const fields: ISessionSearchField[] = [];
		const add = (kind: SessionSearchFieldKind, text: string | undefined) => {
			if (text) {
				fields.push({ kind, text });
			}
		};
		const workspace = session.workspace.get();
		add('folder', workspace?.label);
		// The name of the workspace file it was created in, which Group by Workspace lists it under, and its name now
		add('folder', workspace?.workspaceConfig?.name);
		const workspaceFile = workspace?.workspaceConfig?.uri;
		add('folder', workspaceFile && context.labelWorkspaces?.getWorkspace(workspaceFile)?.name);
		for (const folder of workspace?.folders ?? []) {
			add('folder', folder.name);
		}
		const repository = getSessionRepository(session);
		if (repository) {
			add('repository', `${repository.owner}/${repository.name}`);
		}
		// A standalone archived chat matches only its own title and its session's location.
		if (isSessionChatItem(element)) {
			return { title: getChatTitle(element.chat), chatTitles: [], fields };
		}

		let groupId = this.rows.getGroupId(session, context);
		const visited = new Set<string>();
		while (groupId !== undefined && !visited.has(groupId)) {
			visited.add(groupId);
			const group = this.groups.getGroup(groupId);
			if (!group) {
				break;
			}
			add('group', this.comparisonService.comparisons.get().find(comparison => comparison.groupId === group.id)?.title ?? group.name);
			const sectionId = context.comparisonSectionIds.get(group.id);
			groupId = group.parentId ?? (sectionId === undefined ? undefined : this.rows.getSectionParentId(sectionId));
		}
		for (const folder of workspace?.folders ?? []) {
			add('branch', folder.gitRepository?.branchName);
		}
		add('branch', session.branch?.get());
		for (const pullRequest of getSessionPullRequestSearchTexts(session)) {
			add('pullRequest', pullRequest);
		}
		if (session.environment !== 'local' && session.environment !== 'cloud') {
			add('host', this.providers.getProvider(session.providerId, session.sessionId)?.environment.label);
		}
		return {
			title: this.rows.getComparisonAttemptLabel(session, undefined, context.comparisonAttemptLabels) ?? session.title.get(),
			chatTitles: this.rows.getChats(session).map(chat => this.rows.getComparisonAttemptLabel(session, chat, context.comparisonAttemptLabels) ?? getChatTitle(chat)),
			fields,
		};
	}

	getSearchHint(tree: ObjectTree<SessionListItem, FuzzyScore>, element: ISession | ISessionChatItem, shownTexts: readonly string[]): ISessionSearchHint | undefined {
		const match = this.getMatch(element);
		if (!match?.fieldWords.length && !match?.hint) {
			return undefined;
		}
		const headerLabels: string[] = [];
		if (tree.hasElement(element)) {
			for (let parent = tree.getParentElement(element); parent; parent = tree.getParentElement(parent)) {
				if (isSessionGroupItem(parent)) {
					headerLabels.push(parent.comparison?.title ?? parent.group.name);
				} else if (isSessionSection(parent)) {
					headerLabels.push(parent.label);
				}
			}
		}
		return getSessionSearchHint(match, [...shownTexts, ...headerLabels]);
	}

	set pattern(pattern: string) {
		this.query = new SessionsListSearchQuery(pattern);
		this.matches.clear();
	}

	/** Sets the sessions that the hosts' searches matched for the current query. */
	setHostResults(results: readonly ISessionSearchResult[] | undefined): void {
		this.hostResults = new Map(results?.map(result => [result.session.sessionId, result]));
	}

	/** How a host's search matched a session, which the session's own text does not match. */
	private getHostMatch(session: ISession): ISessionSearchMatch | undefined {
		const result = this.hostResults.get(session.sessionId);
		return result && {
			words: this.query.words,
			titleMatches: result.matchInTitle ? result.highlights : [],
			matchesBeyondTitle: !result.matchInTitle,
			fieldWords: [],
			hint: result.matchInTitle ? undefined : { kind: 'message', text: result.match, matches: result.highlights },
		};
	}

	get wordCount(): number {
		return this.query.words.length;
	}

	/** Forgets the matches of the current query, as the text of sessions may have changed since. */
	invalidate(): void {
		this.matches.clear();
	}

	/** How a session or a standalone chat matches the search, or `undefined` when it does not or there is none. */
	getMatch(element: ISession | ISessionChatItem | IPendingSessionItem, context?: ISessionsListSearchContext): ISessionSearchMatch | undefined {
		if (this.query.isEmpty) {
			return undefined;
		}
		let match = this.matches.get(element);
		if (match === undefined) {
			match = matchSessionSearch(this.query, this.getDocument(element, context ?? this.rows.getContext())) ?? null;
			this.matches.set(element, match);
		}
		return match ?? (isSessionItem(element) ? this.getHostMatch(element) : undefined);
	}

	filter(element: SessionListItem): TreeFilterResult<FuzzyScore> {
		if (this.query.isEmpty) {
			return TreeVisibility.Visible;
		}
		if (isSessionChatItem(element) && !element.standalone) {
			if (!this.getMatch(element.session)) {
				return TreeVisibility.Hidden;
			}
			const titleMatches = findSearchWords(this.query.words, getChatTitle(element.chat));
			return titleMatches.length > 0 ? { data: toSearchFilterData(titleMatches), visibility: TreeVisibility.Visible } : TreeVisibility.Hidden;
		}
		if (isSessionItem(element) || isSessionChatItem(element) || isPendingSessionItem(element)) {
			const match = this.getMatch(element);
			return match ? { data: toSearchFilterData(match.titleMatches), visibility: TreeVisibility.Visible } : TreeVisibility.Hidden;
		}
		return isSessionSection(element) || isSessionGroupItem(element) ? TreeVisibility.Recurse : TreeVisibility.Hidden;
	}
}

/** What a search of the Sessions list shows. */
interface ISessionsListSearchResults {
	/** How many sessions and chats it shows. */
	readonly count: number;
	/** How many of them matched a word outside their title. */
	readonly beyondTitleCount: number;
}

interface ISessionsListFindHost {
	readonly findWidgetContainer?: HTMLElement;
	readonly searchMessage: HTMLElement;
	readonly onDidOpenSession: Event<URI>;
	isPhone(): boolean;
	filterAffectsModel(): boolean;
	update(): void;
	withProgrammaticCollapseChange(run: () => void): void;
	didFilter(): void;
}

/** Coordinates the list's find widget with the model, tree and hosts searching the same pattern. */
export class SessionsListFindController extends AbstractFindController<SessionListItem | null, FuzzyScore> {

	private readonly hostSearch = this.disposables.add(disposableObservableValue<SessionSearchModel | undefined>(this, undefined));
	private readonly telemetry: SessionsListSearchTelemetry;
	private collapseState: Map<string, boolean> | undefined;

	constructor(
		tree: ObjectTree<SessionListItem, FuzzyScore>,
		private readonly search: SessionsListSearchFilter,
		private readonly host: ISessionsListFindHost,
		@IContextViewService contextViewService: IContextViewService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ITelemetryService telemetryService: ITelemetryService,
	) {
		super(tree, search, contextViewService, {
			findWidgetContainer: host.findWidgetContainer,
			styles: defaultFindWidgetStyles,
			placeholder: localize('sessionsList.searchPlaceholder', "Search sessions"),
		});
		this.telemetry = this.disposables.add(new SessionsListSearchTelemetry(telemetryService));
		this.disposables.add(host.onDidOpenSession(() => this.telemetry.resultOpened()));
		this.disposables.add(tree.onDidChangeModel(() => {
			if (this.isOpened()) {
				this.renderResults('refresh');
			}
		}));
		this.disposables.add(autorun(reader => {
			const model = this.hostSearch.read(reader);
			const results = model?.results.read(reader);
			if (!model || !results) {
				return;
			}
			const complete = model.complete.read(reader);
			search.setHostResults(results);
			// Inbox membership and attached comparisons must update before the tree filters again.
			host.update();
			host.withProgrammaticCollapseChange(() => {
				this.refilter();
				this.renderResults(complete ? 'complete' : 'refresh');
			});
		}));
	}

	get isSearching(): boolean {
		return this.search.wordCount > 0;
	}

	/** Only the first word expands rows. Clearing the last word restores the original collapse state. */
	beginUpdate(): Pick<ISessionsListModelInput, 'hasFindPattern' | 'expandForSearch' | 'collapseStateToRestore' | 'matchesSearch'> {
		this.search.invalidate();
		const hasFindPattern = this.isSearching;
		const expandForSearch = hasFindPattern && !this.collapseState;
		const collapseStateToRestore = hasFindPattern ? undefined : this.collapseState;
		if (expandForSearch) {
			this.collapseState = this.captureCollapseState();
		} else if (!hasFindPattern) {
			this.collapseState = undefined;
		}
		return {
			hasFindPattern,
			expandForSearch,
			collapseStateToRestore,
			matchesSearch: hasFindPattern ? (session, context) => !!this.search.getMatch(session, context) : undefined,
		};
	}

	protected applyPattern(pattern: string): void {
		this.updateHostSearch(pattern);
		if (this.isSearching !== !!this.collapseState || this.host.filterAffectsModel()) {
			this.host.update();
		}
		this.host.withProgrammaticCollapseChange(() => {
			this.refilter();
			if (this.isSearching) {
				this.tree.focusNext(0, true, undefined, node => node.filterData !== undefined);
				const [focus] = this.tree.getFocus();
				if (focus !== undefined && this.tree.getNode(focus).filterData !== undefined && this.tree.getRelativeTop(focus) === null) {
					this.tree.reveal(focus, 0.5);
				}
			}
			this.renderResults('pattern');
		});
	}

	private updateHostSearch(pattern: string): void {
		let model = this.hostSearch.get();
		if (!this.isSearching) {
			if (model) {
				this.hostSearch.set(undefined, undefined);
				this.search.setHostResults(undefined);
			}
			return;
		}
		if (!model) {
			const searches = this.providers.getProviders().map(provider => provider.createSessionSearch?.()).filter(isDefined);
			if (!searches.length) {
				return;
			}
			model = new SessionSearchModel(searches);
			this.hostSearch.set(model, undefined);
		}
		model.setQuery(pattern);
	}

	private refilter(): void {
		this.tree.refilter();
		this.host.didFilter();
	}

	private renderResults(reason: 'pattern' | 'refresh' | 'complete'): void {
		const results = this.isSearching ? this.getSearchResults() : undefined;
		const settled = this.hostSearch.get()?.complete.get() ?? true;
		const message = results?.count === 0 && settled ? localize('sessionsList.noResults', "No sessions found") : '';
		const inline = this.host.isPhone();
		const text = inline ? message : '';
		// Replacing unchanged status text makes screen readers announce it again on every refresh.
		if (this.host.searchMessage.textContent !== text) {
			this.host.searchMessage.textContent = text;
		}
		this.renderMessage(!inline && !!message, message);
		if (reason !== 'refresh' && settled && results && results.count > 0) {
			status(results.count === 1
				? localize('sessionsList.oneResult', "1 session found")
				: localize('sessionsList.results', "{0} sessions found", results.count));
		}
		if (reason === 'pattern') {
			this.telemetry.queryChanged(this.search.wordCount, results?.count ?? 0, results?.beyondTitleCount ?? 0);
		} else if (results) {
			this.telemetry.resultsChanged(results.count, results.beyondTitleCount);
		}
	}

	private getSearchResults(): ISessionsListSearchResults {
		let count = 0;
		let beyondTitleCount = 0;
		const visit = (node: ITreeNode<SessionListItem | null, FuzzyScore | undefined>): void => {
			for (const child of node.children) {
				const element = child.element;
				if (!child.visible || !element) {
					continue;
				}
				const match = isSessionItem(element) || isPendingSessionItem(element) || (isSessionChatItem(element) && element.standalone) ? this.search.getMatch(element) : undefined;
				if (match) {
					count++;
					if (match.matchesBeyondTitle) {
						beyondTitleCount++;
					}
				}
				visit(child);
			}
		};
		visit(this.tree.getNode());
		return { count, beyondTitleCount };
	}

	/** The collapse state of the rows that can collapse, by row identity. */
	private captureCollapseState(): Map<string, boolean> {
		const state = new Map<string, boolean>();
		const visit = (node: ITreeNode<SessionListItem | null, FuzzyScore | undefined>): void => {
			for (const child of node.children) {
				if (child.element && child.collapsible) {
					state.set(getSessionListItemId(child.element), child.collapsed);
				}
				visit(child);
			}
		};
		visit(this.tree.getNode());
		return state;
	}
}

type SessionsListSearchEvent = {
	wordCount: number;
	resultCount: number;
	beyondTitleResultCount: number;
	queryChangeCount: number;
	openCount: number;
	durationMs: number;
};

type SessionsListSearchClassification = {
	owner: 'alexdima';
	comment: 'Tracks searches of the Agents window Sessions list, from the first word typed until the query is cleared, the search is closed, or the list is disposed, to measure whether they find sessions. The query text is not collected.';
	wordCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of distinct words in the last query of the search.' };
	resultCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of sessions and chats the last query showed when the search ended, including sessions that arrived or changed after it was typed.' };
	beyondTitleResultCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of those results that matched a word outside their title, such as in a chat title, folder, branch, or pull request.' };
	queryChangeCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the query changed during the search.' };
	openCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of sessions or chats opened from the list during the search.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Time in milliseconds from the first word of the search until it ended.' };
};

/** Logs one event per search of the Sessions list, from its first word until its query is cleared, it is closed, or the list is disposed. */
export class SessionsListSearchTelemetry implements IDisposable {

	private search: { readonly startTime: number; queryChangeCount: number; openCount: number; wordCount: number; resultCount: number; beyondTitleResultCount: number } | undefined;

	constructor(
		private readonly telemetryService: ITelemetryService,
		private readonly now: () => number = Date.now,
	) { }

	/** Records the results of a query. A query without words ends the search. */
	queryChanged(wordCount: number, resultCount: number, beyondTitleResultCount: number): void {
		if (wordCount === 0) {
			this.end();
			return;
		}
		this.search ??= { startTime: this.now(), queryChangeCount: 0, openCount: 0, wordCount: 0, resultCount: 0, beyondTitleResultCount: 0 };
		this.search.queryChangeCount++;
		this.search.wordCount = wordCount;
		this.search.resultCount = resultCount;
		this.search.beyondTitleResultCount = beyondTitleResultCount;
	}

	/** Records the results of the current query after sessions changed, which does not change the query. */
	resultsChanged(resultCount: number, beyondTitleResultCount: number): void {
		if (this.search) {
			this.search.resultCount = resultCount;
			this.search.beyondTitleResultCount = beyondTitleResultCount;
		}
	}

	resultOpened(): void {
		if (this.search) {
			this.search.openCount++;
		}
	}

	/** Ends a search that is still open, such as when the window reloads. */
	dispose(): void {
		this.end();
	}

	private end(): void {
		const search = this.search;
		if (!search) {
			return;
		}
		this.search = undefined;
		this.telemetryService.publicLog2<SessionsListSearchEvent, SessionsListSearchClassification>('agents/sessionsListSearch', {
			wordCount: search.wordCount,
			resultCount: search.resultCount,
			beyondTitleResultCount: search.beyondTitleResultCount,
			queryChangeCount: search.queryChangeCount,
			openCount: search.openCount,
			durationMs: Math.max(0, this.now() - search.startTime),
		});
	}
}
