/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../../../base/browser/mouseEvent.js';
import { status } from '../../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { Action } from '../../../../../../../base/common/actions.js';
import { equals } from '../../../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { escapeIcons } from '../../../../../../../base/common/iconLabels.js';
import { KeyCode, KeyMod } from '../../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../../../base/common/map.js';
import { autorun, constObservable, IObservable, observableFromEventOpts, observableValue } from '../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../../nls.js';
import { IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { IChatService } from '../../../../common/chatService/chatService.js';
import { IChatModel } from '../../../../common/model/chatModel.js';
import { isResponseVM } from '../../../../common/model/chatViewModel.js';
import { IWorkPresentation, IWorkPresentationAction, IWorkPresentationMedia, IWorkPresentationVariant, parseWorkPresentation, parseWorkPresentationDecisionsMessage, toWorkPresentationDecisionsMessage, WORK_PRESENTATION_LANGUAGE_ID, WorkPresentationKind, WorkPresentationMediaType } from '../../../../../../../platform/agentHost/common/workPresentation.js';
import { IChatWidgetService } from '../../../chat.js';
import { IDisposableReference } from '../chatCollections.js';
import { EditorPool } from '../chatContentCodePools.js';
import { IChatContentPartRenderContext } from '../chatContentParts.js';
import { IChatOutputPartStateCache } from '../chatOutputPartStateCache.js';
import { IChatWorkPresentationPart, IChatWorkPresentationRenderer } from '../chatWorkPresentation.js';
import { CodeBlockPart, ICodeBlockData } from '../codeBlockPart.js';
import { WorkPresentationAnnotator } from './chatWorkPresentationAnnotator.js';
import { formatWorkPresentationTime, getWorkPresentationMediaLabel, IWorkPresentationAnnotationSource, IWorkPresentationFrame, IWorkPresentationTimelineComment, WorkPresentationMediaLoader, WorkPresentationMediaView } from './chatWorkPresentationMedia.js';
import './media/chatWorkPresentation.css';

type WorkPresentationLayout = 'card' | 'compare';

/**
 * Picks the layout from the content: options and before/after pairs read best side by side; anything
 * else leads with one visual at a time.
 */
function chooseLayout(presentation: IWorkPresentation): WorkPresentationLayout {
	const hasBeforeAndAfter = presentation.media.some(media => media.role === 'before') && presentation.media.some(media => media.role === 'after');
	return presentation.variants.length || hasBeforeAndAfter ? 'compare' : 'card';
}

/**
 * The comments that the user added on the timeline of each recording, by presentation and file. They are
 * kept in memory only, for the most recent recordings: they outlive the part when its row is recycled,
 * but not a reload.
 */
const timelineComments = new LRUCache<string, IWorkPresentationTimelineComment[]>(100);

/** The option the user picked for each open item but has not sent yet, by presentation. Kept like {@link timelineComments}. */
const pendingOpenItemChoices = new LRUCache<string, readonly (number | undefined)[]>(100);

function getKindPresentation(kind: WorkPresentationKind): { readonly icon: ThemeIcon; readonly label: string } {
	switch (kind) {
		case 'fix': return { icon: Codicon.bug, label: localize('chat.workPresentation.kind.fix', "Bug Fix") };
		case 'feature': return { icon: Codicon.sparkle, label: localize('chat.workPresentation.kind.feature', "Feature") };
		case 'performance': return { icon: Codicon.dashboard, label: localize('chat.workPresentation.kind.performance', "Performance") };
		case 'refactor': return { icon: Codicon.tools, label: localize('chat.workPresentation.kind.refactor', "Refactor") };
		case 'investigation': return { icon: Codicon.search, label: localize('chat.workPresentation.kind.investigation', "Investigation") };
		case 'variants': return { icon: Codicon.versions, label: localize('chat.workPresentation.kind.variants', "Options") };
		default: return { icon: Codicon.info, label: localize('chat.workPresentation.kind.other', "Result") };
	}
}

function getVariantAction(variant: IWorkPresentationVariant): IWorkPresentationAction {
	return variant.action ?? {
		label: localize('chat.workPresentation.useVariant', "Use {0}", variant.id),
		prompt: `Go with variant ${variant.id} (${variant.title}).`,
	};
}

/** The actions a user can choose: one per variant, then the presentation's own. */
function getActions(presentation: IWorkPresentation): readonly IWorkPresentationAction[] {
	return [...presentation.variants.map(getVariantAction), ...presentation.actions];
}

function getMediaTypeName(type: WorkPresentationMediaType): string {
	switch (type) {
		case 'image': return localize('chat.workPresentation.type.image', "image");
		case 'video': return localize('chat.workPresentation.type.video', "video");
		case 'mermaid': return localize('chat.workPresentation.type.mermaid', "diagram");
		case 'html': return localize('chat.workPresentation.type.html', "report");
	}
}

/** A plain-text alternative of a presentation, for the accessible view. It names what the visual part shows. */
function describeWorkPresentation(presentation: IWorkPresentation): string {
	const lines: string[] = [presentation.title];
	const list = (heading: string, items: readonly string[]) => {
		if (items.length) {
			lines.push(heading, ...items.map(item => `- ${item}`));
		}
	};
	const describeMedia = (media: IWorkPresentationMedia) => media.caption
		? localize('chat.workPresentation.describe.mediaWithCaption', "{0} ({1}): {2}", getWorkPresentationMediaLabel(media), getMediaTypeName(media.type), media.caption)
		: localize('chat.workPresentation.describe.media', "{0} ({1})", getWorkPresentationMediaLabel(media), getMediaTypeName(media.type));
	if (presentation.issue) {
		lines.push(presentation.issue.url
			? localize('chat.workPresentation.describe.issueWithUrl', "Issue: {0} ({1})", presentation.issue.label, presentation.issue.url)
			: localize('chat.workPresentation.describe.issue', "Issue: {0}", presentation.issue.label));
	}
	if (presentation.problem) {
		lines.push(localize('chat.workPresentation.describe.problem', "Problem: {0}", presentation.problem));
	}
	lines.push(presentation.kind === 'investigation'
		? localize('chat.workPresentation.describe.finding', "Finding: {0}", presentation.solution)
		: localize('chat.workPresentation.describe.change', "Change: {0}", presentation.solution));
	list(localize('chat.workPresentation.describe.changes', "What changed:"), presentation.changes);
	list(localize('chat.workPresentation.describe.visuals', "Visuals:"), presentation.media.map(describeMedia));
	list(localize('chat.workPresentation.describe.checks', "Checks:"), presentation.media.flatMap(media => media.checks ?? []).map(({ title, passed, expected, found }) => passed
		? localize('chat.workPresentation.describe.passed', "Passed: {0}, {1}", title, expected)
		: localize('chat.workPresentation.describe.failed', "Failed: {0}, expected {1}, found {2}", title, expected, found)));
	list(localize('chat.workPresentation.describe.metrics', "Metrics:"), presentation.metrics.map(metric => {
		const value = metric.before
			? localize('chat.workPresentation.describe.metricChange', "{0}: {1} to {2}", metric.label, metric.before, metric.after)
			: localize('chat.workPresentation.describe.metric', "{0}: {1}", metric.label, metric.after);
		return metric.tone === 'positive' ? localize('chat.workPresentation.describe.metricBetter', "{0} (better)", value)
			: metric.tone === 'negative' ? localize('chat.workPresentation.describe.metricWorse', "{0} (worse)", value)
				: value;
	}));
	for (const variant of presentation.variants) {
		const heading = localize('chat.workPresentation.variantLabel', "Option {0}: {1}", variant.id, variant.title);
		lines.push(variant.summary ? localize('chat.workPresentation.describe.variantSummary', "{0}. {1}", heading, variant.summary) : heading, ...variant.media.map(media => `- ${describeMedia(media)}`));
	}
	list(localize('chat.workPresentation.describe.openItems', "Needs your call:"), presentation.openItems.map(item => {
		const options = item.options.map(option => option.label).join(', ');
		return item.detail
			? localize('chat.workPresentation.describe.openItemWithDetail', "{0}: {1} Options: {2}", item.title, item.detail, options)
			: localize('chat.workPresentation.describe.openItem', "{0}. Options: {1}", item.title, options);
	}));
	list(localize('chat.workPresentation.describe.notes', "Worth knowing:"), presentation.notes);
	const actions = getActions(presentation);
	if (actions.length) {
		lines.push(localize('chat.workPresentation.describe.actions', "Actions: {0}", actions.map(action => action.label).join(', ')));
	}
	return lines.join('\n');
}

function icon(parent: HTMLElement, themeIcon: ThemeIcon, className?: string): HTMLElement {
	const element = dom.append(parent, dom.$(ThemeIcon.asCSSSelector(themeIcon) + (className ? `.${className}` : '')));
	element.setAttribute('aria-hidden', 'true');
	return element;
}

/**
 * How the user continued after the presentation: by choosing one of its actions, by sending their choices on
 * its open items, or by replying in chat. A chosen action is identified by its position in {@link getActions},
 * as several actions can have the same label.
 */
export type WorkPresentationDecision =
	| { readonly kind: 'action'; readonly actionIndex: number; readonly label: string }
	| { readonly kind: 'openItems'; readonly choices: readonly (number | undefined)[] }
	| { readonly kind: 'reply'; readonly text: string };

function isSameDecision(a: WorkPresentationDecision | undefined, b: WorkPresentationDecision | undefined): boolean {
	switch (a?.kind) {
		case 'action': return b?.kind === 'action' && a.actionIndex === b.actionIndex && a.label === b.label;
		case 'openItems': return b?.kind === 'openItems' && equals(a.choices, b.choices);
		case 'reply': return b?.kind === 'reply' && a.text === b.text;
		default: return !b;
	}
}

/** How the user continued after the response of {@link requestId}, which shows {@link presentation}; `undefined` while they have not. */
export function getWorkPresentationDecision(model: Pick<IChatModel, 'getRequests'>, requestId: string, presentation: IWorkPresentation): WorkPresentationDecision | undefined {
	const requests = model.getRequests();
	const index = requests.findIndex(request => request.id === requestId);
	// The user's continuation: a system notification can start a turn without the user deciding anything.
	const next = index >= 0 ? requests.slice(index + 1).find(request => !request.isSystemInitiated) : undefined;
	if (!next) {
		return undefined;
	}
	const text = next.message.text.trim();
	const actions = getActions(presentation);
	const actionIndex = actions.findIndex(action => action.prompt.trim() === text);
	if (actionIndex >= 0) {
		return { kind: 'action', actionIndex, label: actions[actionIndex].label };
	}
	const choices = parseWorkPresentationDecisionsMessage(presentation, text);
	return choices ? { kind: 'openItems', choices } : { kind: 'reply', text };
}

/**
 * Shows a work presentation in a response: a short, visual summary of what an agent did, with actions
 * to decide how to continue. A block that does not validate shows its source and the reason instead.
 */
export class ChatWorkPresentationPart extends Disposable implements IChatWorkPresentationPart {

	readonly element = dom.$('.chat-work-presentation');

	/** The editor that shows the source, created only when the source is shown, as most presentations never are. */
	private readonly source = this._register(new MutableDisposable<IDisposableReference<CodeBlockPart>>());
	private width: number;
	private readonly visualContainer = dom.$('.chat-wp-visual');
	private readonly sourceContainer = dom.$('.chat-wp-source-container');
	private readonly sourceAction: Action;
	private readonly stateKey: string;
	private readonly presentation: IWorkPresentation | undefined;
	private readonly loader: WorkPresentationMediaLoader;
	private readonly annotator = this._register(new MutableDisposable<WorkPresentationAnnotator>());
	private readonly decision: IObservable<WorkPresentationDecision | undefined>;
	private readonly chatSessionResource: URI;

	constructor(
		private readonly data: ICodeBlockData,
		context: IChatContentPartRenderContext,
		private readonly editorPool: EditorPool,
		private readonly onDidChangeHeight: () => void,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IChatOutputPartStateCache private readonly stateCache: IChatOutputPartStateCache,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatService chatService: IChatService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		this.element.setAttribute('data-chat-find-ignore', '');
		this.chatSessionResource = data.chatSessionResource;
		// Keyed by the request, whose id survives reloading the session's history; the response's does not.
		const stableElementId = isResponseVM(data.element) ? data.element.requestId : data.element.id;
		this.stateKey = `workPresentation/${data.chatSessionResource.toString()}/${stableElementId}/${data.codeBlockIndex}`;
		this.width = context.currentWidth.get();
		this.sourceAction = this._register(new Action('chat.workPresentation.source', localize('chat.workPresentation.source', "Show Source"), undefined, true, async () => {
			this.showSource(!this.sourceAction.checked);
			this.focus();
		}));
		this.loader = this._register(instantiationService.createInstance(WorkPresentationMediaLoader));

		const result = parseWorkPresentation(data.text);
		this.presentation = result.presentation;
		const presentation = result.presentation;
		if (!presentation) {
			this.decision = constObservable(undefined);
			this.sourceAction.enabled = false;
			const notice = dom.append(this.element, dom.$('.chat-wp-notice'));
			notice.textContent = localize('chat.workPresentation.invalid', "This presentation could not be shown, so its source is shown instead. {0}", result.error);
		} else {
			const model = chatService.getSession(data.chatSessionResource);
			const requestId = isResponseVM(data.element) ? data.element.requestId : undefined;
			this.decision = model && requestId
				? observableFromEventOpts<WorkPresentationDecision | undefined>({
					owner: this,
					equalsFn: isSameDecision,
				}, model.onDidChange, () => getWorkPresentationDecision(model, requestId, presentation))
				: constObservable(undefined);
			this.registerVisualListeners(presentation);
			this.renderPresentation(presentation, this._register(new DisposableStore()));
		}

		this.element.append(this.visualContainer, this.sourceContainer);
		this.applyViewState();
	}

	get uri() {
		return this.source.value?.object.uri;
	}

	get isFocused(): boolean {
		return dom.isAncestorOfActiveElement(this.element);
	}

	hasSameContent(text: string, fenceInfo: string): boolean {
		return this.data.text === text && fenceInfo === WORK_PRESENTATION_LANGUAGE_ID;
	}

	layout(width: number): void {
		this.width = width;
		this.source.value?.object.layout(width);
	}

	onDidRemount(): void {
		const changed = this.applyViewState();
		this.source.value?.object.onDidRemount();
		if (changed) {
			this.onDidChangeHeight();
		}
	}

	focus(): void {
		if (this.sourceContainer.hidden) {
			this.element.focus();
		} else {
			this.getSource().focus();
		}
	}

	reveal(): boolean {
		if (!this.sourceContainer.hidden) {
			return false;
		}
		this.showSource(true);
		return true;
	}

	//#region Rendering

	private renderPresentation(presentation: IWorkPresentation, store: DisposableStore): void {
		if (presentation.media[0]?.checks?.length) {
			return this.renderTest(presentation, presentation.media[0], store);
		}
		const layout = chooseLayout(presentation);
		const root = dom.append(this.visualContainer, dom.$(`.chat-wp.layout-${layout}`));
		this.renderHeader(root, presentation, store);
		if (layout === 'compare') {
			this.renderCompare(root, presentation, store);
		} else {
			this.renderCard(root, presentation, store);
		}
	}

	private renderHeader(parent: HTMLElement, presentation: IWorkPresentation, store: DisposableStore): void {
		const header = dom.append(parent, dom.$('.chat-wp-header'));
		const heading = dom.append(header, dom.$('.chat-wp-heading'));
		const kind = getKindPresentation(presentation.kind);
		const badge = dom.append(heading, dom.$(`.chat-wp-kind.kind-${presentation.kind}`));
		icon(badge, kind.icon);
		dom.append(badge, dom.$('span')).textContent = kind.label;
		const title = dom.append(heading, dom.$('.chat-wp-title'));
		title.setAttribute('role', 'heading');
		title.setAttribute('aria-level', '3');
		title.textContent = presentation.title;
		if (presentation.issue) {
			const issue = presentation.issue;
			if (issue.url) {
				const link = dom.append(heading, dom.$<HTMLAnchorElement>('a.chat-wp-issue'));
				link.href = issue.url;
				link.tabIndex = 0;
				icon(link, Codicon.issues);
				dom.append(link, dom.$('span')).textContent = issue.label;
				store.add(dom.addDisposableListener(link, dom.EventType.CLICK, event => {
					dom.EventHelper.stop(event, true);
					this.openerService.open(URI.parse(issue.url!), { fromUserGesture: true });
				}));
			} else {
				const chip = dom.append(heading, dom.$('.chat-wp-issue'));
				icon(chip, Codicon.issues);
				dom.append(chip, dom.$('span')).textContent = issue.label;
			}
		}

	}

	private renderSummary(parent: HTMLElement, presentation: IWorkPresentation): void {
		const summary = dom.append(parent, dom.$('.chat-wp-summary'));
		if (presentation.problem) {
			this.renderSummaryRow(summary, 'problem', Codicon.bug, localize('chat.workPresentation.problem', "Problem"), presentation.problem);
		}
		this.renderSummaryRow(summary, 'solution', Codicon.lightbulb, presentation.kind === 'investigation' ? localize('chat.workPresentation.finding', "Finding") : localize('chat.workPresentation.change', "Change"), presentation.solution);
	}

	private renderSummaryRow(parent: HTMLElement, className: string, themeIcon: ThemeIcon, label: string, text: string): void {
		const row = dom.append(parent, dom.$(`.chat-wp-summary-row.${className}`));
		const labelElement = dom.append(row, dom.$('.chat-wp-summary-label'));
		icon(labelElement, themeIcon);
		dom.append(labelElement, dom.$('span')).textContent = label;
		dom.append(row, dom.$('.chat-wp-summary-text')).textContent = text;
	}

	private createMediaView(media: IWorkPresentationMedia, store: DisposableStore, options?: { readonly showLabel?: boolean; readonly showCaption?: boolean }): WorkPresentationMediaView {
		let comments: IWorkPresentationTimelineComment[] | undefined;
		if (media.type === 'video' && media.path) {
			const key = `${this.stateKey}/${media.path}`;
			comments = timelineComments.get(key);
			if (!comments) {
				timelineComments.set(key, comments = []);
			}
		}
		return store.add(this.instantiationService.createInstance(WorkPresentationMediaView, media, {
			loader: this.loader,
			chatSessionResource: this.chatSessionResource,
			onDidChangeHeight: () => this.onDidChangeHeight(),
			onAnnotate: source => this.annotate(source),
			timelineComments: comments,
			onTimelineComment: (comment, frame) => this.addTimelineComment(media, comment, frame),
			showLabel: options?.showLabel,
			showCaption: options?.showCaption,
		}));
	}

	/** Shows one visual at a time with a tab for each. */
	private renderGallery(parent: HTMLElement, media: readonly IWorkPresentationMedia[], store: DisposableStore, label: string): void {
		if (!media.length) {
			return;
		}
		const gallery = dom.append(parent, dom.$('.chat-wp-gallery'));
		const panelId = `chat-wp-panel-${generateUuid()}`;
		const tabs: HTMLButtonElement[] = [];
		if (media.length > 1) {
			const tablist = dom.append(gallery, dom.$('.chat-wp-tabs'));
			tablist.setAttribute('role', 'tablist');
			tablist.setAttribute('aria-label', label);
			media.forEach((item, index) => {
				const tab = dom.append(tablist, dom.$<HTMLButtonElement>('button.chat-wp-tab'));
				tab.type = 'button';
				tab.setAttribute('role', 'tab');
				tab.setAttribute('aria-controls', panelId);
				if (item.role) {
					dom.append(tab, dom.$(`span.chat-wp-role-dot.${item.role}`)).setAttribute('aria-hidden', 'true');
				}
				dom.append(tab, dom.$('span')).textContent = getWorkPresentationMediaLabel(item);
				store.add(dom.addDisposableListener(tab, dom.EventType.CLICK, () => select(index)));
				tabs.push(tab);
			});
			store.add(dom.addDisposableListener(tablist, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				const current = tabs.indexOf(event.target as HTMLButtonElement);
				let next: number | undefined;
				if (keyboardEvent.equals(KeyCode.RightArrow)) {
					next = (current + 1) % tabs.length;
				} else if (keyboardEvent.equals(KeyCode.LeftArrow)) {
					next = (current - 1 + tabs.length) % tabs.length;
				} else if (keyboardEvent.equals(KeyCode.Home)) {
					next = 0;
				} else if (keyboardEvent.equals(KeyCode.End)) {
					next = tabs.length - 1;
				}
				if (next !== undefined) {
					dom.EventHelper.stop(event, true);
					select(next);
					tabs[next].focus();
				}
			}));
		}
		const panel = dom.append(gallery, dom.$('.chat-wp-gallery-panel'));
		panel.id = panelId;
		panel.setAttribute('role', media.length > 1 ? 'tabpanel' : 'group');
		panel.setAttribute('aria-label', label);
		const views = new Map<number, WorkPresentationMediaView>();
		const select = (index: number) => {
			tabs.forEach((tab, tabIndex) => {
				tab.setAttribute('aria-selected', String(tabIndex === index));
				tab.tabIndex = tabIndex === index ? 0 : -1;
			});
			for (const [viewIndex, view] of views) {
				view.element.hidden = viewIndex !== index;
				if (viewIndex !== index) {
					view.video?.pause();
				}
			}
			let view = views.get(index);
			if (!view) {
				view = this.createMediaView(media[index], store);
				views.set(index, view);
				panel.appendChild(view.element);
			}
			this.onDidChangeHeight();
		};
		select(0);
	}

	private renderMetrics(parent: HTMLElement, presentation: IWorkPresentation): void {
		if (!presentation.metrics.length) {
			return;
		}
		const metrics = dom.append(parent, dom.$('.chat-wp-metrics'));
		for (const metric of presentation.metrics) {
			const element = dom.append(metrics, dom.$('.chat-wp-metric'));
			dom.append(element, dom.$('.chat-wp-metric-label')).textContent = metric.label;
			const value = dom.append(element, dom.$('.chat-wp-metric-value'));
			if (metric.before) {
				const before = dom.append(value, dom.$('span.chat-wp-metric-before'));
				before.textContent = metric.before;
				before.setAttribute('aria-label', localize('chat.workPresentation.metricBefore', "before: {0}", metric.before));
				icon(value, Codicon.arrowRight, 'chat-wp-metric-arrow');
			}
			const after = dom.append(value, dom.$('span.chat-wp-metric-after'));
			after.textContent = metric.after;
			if (metric.tone === 'positive' || metric.tone === 'negative') {
				const toneIcon = icon(value, metric.tone === 'positive' ? Codicon.pass : Codicon.error, `chat-wp-tone.${metric.tone}`);
				toneIcon.removeAttribute('aria-hidden');
				toneIcon.setAttribute('role', 'img');
				toneIcon.setAttribute('aria-label', metric.tone === 'positive' ? localize('chat.workPresentation.better', "better") : localize('chat.workPresentation.worse', "worse"));
			}
		}
	}

	private renderList(parent: HTMLElement, items: readonly string[], className: string): void {
		const list = dom.append(parent, dom.$(`ul.chat-wp-list.${className}`));
		for (const item of items) {
			dom.append(list, dom.$('li')).textContent = item;
		}
	}

	private renderDisclosure(parent: HTMLElement, summary: string, items: readonly string[], className: string, store: DisposableStore): void {
		if (!items.length) {
			return;
		}
		const details = dom.append(parent, dom.$<HTMLDetailsElement>(`details.chat-wp-disclosure.${className}`));
		const summaryElement = dom.append(details, dom.$('summary'));
		icon(summaryElement, Codicon.chevronRight, 'chat-wp-disclosure-chevron');
		dom.append(summaryElement, dom.$('span')).textContent = summary;
		this.renderList(details, items, className);
		store.add(dom.addDisposableListener(details, 'toggle', () => this.onDidChangeHeight()));
		// Chat binds Enter to Edit Request wherever no text input has focus, so the summary handles it itself.
		store.add(dom.addDisposableListener(summaryElement, dom.EventType.KEY_DOWN, event => {
			if (new StandardKeyboardEvent(event).equals(KeyCode.Enter)) {
				dom.EventHelper.stop(event, true);
				details.open = !details.open;
			}
		}));
	}

	private renderVariantColumn(parent: HTMLElement, variant: IWorkPresentationVariant, variantIndex: number, store: DisposableStore, options: { readonly withAction: boolean }): WorkPresentationMediaView[] {
		const column = dom.append(parent, dom.$('.chat-wp-variant'));
		column.setAttribute('role', 'group');
		column.setAttribute('aria-label', localize('chat.workPresentation.variantLabel', "Option {0}: {1}", variant.id, variant.title));
		const header = dom.append(column, dom.$('.chat-wp-variant-header'));
		dom.append(header, dom.$('span.chat-wp-variant-id')).textContent = variant.id;
		dom.append(header, dom.$('span.chat-wp-variant-title')).textContent = variant.title;
		if (variant.summary) {
			dom.append(column, dom.$('.chat-wp-variant-summary')).textContent = variant.summary;
		}
		const views = variant.media.map(media => this.createMediaView(media, store, { showLabel: variant.media.length > 1 }));
		for (const view of views) {
			column.appendChild(view.element);
		}
		if (options.withAction) {
			const actions = dom.append(column, dom.$('.chat-wp-variant-actions'));
			// The variants' actions come first in getActions.
			this.renderActionButton(actions, getVariantAction(variant), variantIndex, true, store);
		}
		return views;
	}

	private renderVariantGrid(parent: HTMLElement, presentation: IWorkPresentation, store: DisposableStore, withActions: boolean): void {
		if (!presentation.variants.length) {
			return;
		}
		const grid = dom.append(parent, dom.$('.chat-wp-columns'));
		const views = presentation.variants.flatMap((variant, index) => this.renderVariantColumn(grid, variant, index, store, { withAction: withActions }));
		this.renderPlayTogether(parent, views, store);
	}

	/**
	 * Plays and pauses every recording in a comparison together. While they are paused part way, Restart plays them
	 * from the start. The buttons follow the recordings, so pausing one with its own controls updates them too.
	 */
	private renderPlayTogether(parent: HTMLElement, views: readonly WorkPresentationMediaView[], store: DisposableStore): void {
		const videos = views.flatMap(view => view.video ? [view.video] : []);
		if (videos.length < 2) {
			return;
		}
		const row = dom.append(parent, dom.$('.chat-wp-play-together'));
		const toggle = store.add(new Button(row, { ...defaultButtonStyles, secondary: true, supportIcons: true }));
		const restart = store.add(new Button(row, { ...defaultButtonStyles, secondary: true, supportIcons: true }));
		restart.label = `$(${Codicon.debugRestart.id}) ${localize('chat.workPresentation.restartTogether', "Restart")}`;

		const isPlaying = () => videos.some(video => !video.paused);
		const play = (fromStart: boolean) => {
			for (const video of videos) {
				if (fromStart) {
					video.currentTime = 0;
				}
				video.play().catch(() => { /* not loaded yet */ });
			}
		};
		const update = () => {
			const playing = isPlaying();
			toggle.label = playing
				? `$(${Codicon.debugPause.id}) ${localize('chat.workPresentation.pauseTogether', "Pause Side by Side")}`
				: `$(${Codicon.play.id}) ${localize('chat.workPresentation.playTogether', "Play Side by Side")}`;
			dom.setVisibility(!playing && videos.some(video => video.currentTime > 0), restart.element);
		};
		for (const video of videos) {
			for (const type of ['play', 'pause', 'seeked', 'emptied']) {
				store.add(dom.addDisposableListener(video, type, update));
			}
		}
		store.add(toggle.onDidClick(() => {
			if (isPlaying()) {
				for (const video of videos) {
					video.pause();
				}
			} else {
				play(!videos.some(video => video.currentTime > 0));
			}
		}));
		store.add(restart.onDidClick(() => {
			play(true);
			// Restart hides once the recordings play, so keep focus on the row.
			toggle.focus();
		}));
		update();
	}

	/**
	 * Open items: what the agent left for the user to decide, each with its own options. Picking an option only
	 * selects it, and picking it again clears it. Send sends every choice as one message, so the agent gets them all
	 * at once instead of starting on the first while the user still decides the rest.
	 */
	private renderOpenItems(parent: HTMLElement, presentation: IWorkPresentation, store: DisposableStore): void {
		const items = presentation.openItems;
		if (!items.length) {
			return;
		}
		const key = `${this.stateKey}/openItems`;
		const choices = observableValue<readonly (number | undefined)[]>(this, pendingOpenItemChoices.get(key) ?? items.map(() => undefined));

		const section = dom.append(parent, dom.$('.chat-wp-open-items'));
		const headingId = `chat-wp-open-items-${generateUuid()}`;
		section.setAttribute('role', 'group');
		section.setAttribute('aria-labelledby', headingId);
		const heading = dom.append(section, dom.$('.chat-wp-open-items-heading'));
		heading.id = headingId;
		icon(heading, Codicon.question);
		dom.append(heading, dom.$('span')).textContent = localize('chat.workPresentation.openItems', "Needs your call");

		const list = dom.append(section, dom.$('ol.chat-wp-open-item-list'));
		const rows = items.map((item, itemIndex) => {
			const row = dom.append(dom.append(list, dom.$('li.chat-wp-open-item')), dom.$('.chat-wp-open-item-row'));
			const text = dom.append(row, dom.$('.chat-wp-open-item-text'));
			const title = dom.append(text, dom.$('.chat-wp-open-item-title'));
			title.id = `${headingId}-${itemIndex}`;
			title.textContent = item.title;
			if (item.detail) {
				dom.append(text, dom.$('.chat-wp-open-item-detail')).textContent = item.detail;
			}
			const group = dom.append(row, dom.$('.chat-wp-open-item-options'));
			group.setAttribute('role', 'group');
			group.setAttribute('aria-labelledby', title.id);
			const buttons = item.options.map((option, optionIndex) => {
				const button = dom.append(group, dom.$<HTMLButtonElement>('button.chat-wp-option'));
				button.type = 'button';
				icon(button, Codicon.check);
				dom.append(button, dom.$('span')).textContent = option.label;
				store.add(this.hoverService.setupDelayedHover(button, { content: option.prompt }));
				store.add(dom.addDisposableListener(button, dom.EventType.CLICK, () => {
					if (this.decision.get()) {
						return;
					}
					const next = [...choices.get()];
					next[itemIndex] = next[itemIndex] === optionIndex ? undefined : optionIndex;
					pendingOpenItemChoices.set(key, next);
					choices.set(next, undefined);
				}));
				return button;
			});
			const undecided = dom.append(group, dom.$('span.chat-wp-open-item-undecided'));
			undecided.textContent = localize('chat.workPresentation.undecided', "No decision");
			return { buttons, undecided };
		});

		const footer = dom.append(section, dom.$('.chat-wp-open-items-footer'));
		const send = store.add(new Button(footer, { ...defaultButtonStyles, secondary: true }));
		const progress = dom.append(footer, dom.$('span.chat-wp-open-items-status'));
		store.add(send.onDidClick(() => this.sendDecisions(presentation, choices.get())));

		store.add(autorun(reader => {
			const decision = this.decision.read(reader);
			// Once the user continued, show what they sent; nothing is chosen when they continued another way.
			const shown = decision?.kind === 'openItems' ? decision.choices : decision ? [] : choices.read(reader);
			rows.forEach(({ buttons, undecided }, itemIndex) => {
				buttons.forEach((button, optionIndex) => {
					button.setAttribute('aria-pressed', String(shown[itemIndex] === optionIndex));
					button.disabled = !!decision;
				});
				dom.setVisibility(decision?.kind === 'openItems' && shown[itemIndex] === undefined, undecided);
			});
			dom.setVisibility(!decision, footer);
			const count = shown.filter(choice => choice !== undefined).length;
			send.enabled = count > 0;
			send.label = count === 0
				? localize('chat.workPresentation.sendDecisionsNone', "Send Decisions")
				: count === 1
					? localize('chat.workPresentation.sendDecision', "Send 1 Decision")
					: localize('chat.workPresentation.sendDecisions', "Send {0} Decisions", count);
			progress.textContent = count === 0
				? localize('chat.workPresentation.openItemsHint', "Pick an option for each item you want to decide.")
				: count < items.length
					? localize('chat.workPresentation.openItemsPartial', "{0} of {1} decided. The rest are sent as undecided.", count, items.length)
					: '';
			this.onDidChangeHeight();
		}));
	}

	/**
	 * Renders the action at {@link actionIndex} in {@link getActions}, which stays available after the user decided.
	 * The action they chose shows a check mark, and screen readers describe it as chosen.
	 */
	private renderActionButton(parent: HTMLElement, action: IWorkPresentationAction, actionIndex: number, primary: boolean, store: DisposableStore): Button {
		const button = store.add(new Button(parent, { ...defaultButtonStyles, secondary: !primary, title: action.prompt, supportIcons: true }));
		store.add(autorun(reader => {
			const decision = this.decision.read(reader);
			const chosen = decision?.kind === 'action' && decision.actionIndex === actionIndex;
			const label = escapeIcons(action.label);
			button.label = chosen ? `$(${Codicon.check.id}) ${label}` : label;
			if (chosen) {
				button.element.setAttribute('aria-description', localize('chat.workPresentation.chosenDescription', "You chose this action"));
			} else {
				button.element.removeAttribute('aria-description');
			}
		}));
		store.add(button.onDidClick(() => this.runAction(action)));
		return button;
	}

	private renderFooter(parent: HTMLElement, presentation: IWorkPresentation, store: DisposableStore, options: { readonly includeVariantActions: boolean }): void {
		const footer = dom.append(parent, dom.$('.chat-wp-footer'));
		// The compare layout shows the variants' actions in their columns instead.
		const firstIndex = options.includeVariantActions ? 0 : presentation.variants.length;
		const actions = getActions(presentation).slice(firstIndex);
		if (actions.length) {
			const buttons = dom.append(footer, dom.$('.chat-wp-actions'));
			const primaryIndex = Math.max(0, actions.findIndex(action => action.primary));
			actions.forEach((action, index) => this.renderActionButton(buttons, action, firstIndex + index, index === primaryIndex, store));
		}
		let line: HTMLElement | undefined;
		store.add(autorun(reader => {
			const decision = this.decision.read(reader);
			footer.classList.toggle('decided', !!decision);
			line?.remove();
			if (decision) {
				line = dom.append(footer, dom.$('.chat-wp-decision'));
				icon(line, decision.kind === 'reply' ? Codicon.comment : Codicon.check);
				dom.append(line, dom.$('span')).textContent = decision.kind === 'action'
					? localize('chat.workPresentation.chose', "You chose \"{0}\"", decision.label)
					: decision.kind === 'openItems'
						? localize('chat.workPresentation.decided', "You decided {0} of {1} open items", decision.choices.filter(choice => choice !== undefined).length, presentation.openItems.length)
						: localize('chat.workPresentation.replied', "You replied in chat");
			} else {
				line = dom.append(footer, dom.$('.chat-wp-hint'));
				icon(line, Codicon.comment);
				dom.append(line, dom.$('span')).textContent = actions.length
					? localize('chat.workPresentation.hint', "Or reply in chat. Annotate a screenshot or video frame to point at what should change.")
					: localize('chat.workPresentation.hintNoActions', "Reply in chat to continue. Annotate a screenshot or video frame to point at what should change.");
			}
			this.onDidChangeHeight();
		}));
	}

	//#endregion

	//#region Layouts

	/** Test: the recording, with a bar for each check under its slider, next to the verdict and the checks. */
	private renderTest(presentation: IWorkPresentation, { checks = [], ...media }: IWorkPresentationMedia, store: DisposableStore): void {
		const duration = checks[checks.length - 1].end;
		const video = dom.$<HTMLVideoElement>('video', { onclick: () => toggle.click(), onpause: () => update(), onseeked: () => seek(next) });
		let next: number | undefined;
		// One jump at a time, as a new one keeps the one before it from showing its picture.
		const seek = (time?: number) => {
			next = video.seeking ? time : undefined;
			if (time !== undefined && !video.seeking) {
				video.currentTime = time;
			}
			update();
		};
		const play = () => video.play().catch(() => { /* not loaded yet */ });
		const toggle = dom.$('button', { onclick: () => video.paused ? play() : video.pause() });
		const slider = dom.$<HTMLInputElement>('input', { type: 'range', max: duration, step: 'any', 'aria-label': presentation.title });
		slider.oninput = () => seek(slider.valueAsNumber);
		const position = dom.$('.chat-wp-media-caption');
		const bars = checks.map(({ passed, start, end }) => dom.$('.chat-wp-timeline-progress', {
			style: `left: ${start / duration * 100}%; right: calc(${100 - end / duration * 100}% + 3px); background: var(--vscode-charts-${passed ? 'green' : 'red'})`
		}));
		const recording = dom.$('.chat-wp-media', undefined, video,
			dom.$('.chat-wp-timeline', undefined, toggle, dom.$('.chat-wp-timeline-track', undefined, ...bars, slider), position));
		this.loader.loadObjectUrl(media).then(url => video.src = url, error => recording.replaceChildren(dom.$('.chat-wp-media-error', undefined, error.message)));

		const result = (passed: boolean) => dom.$(`${ThemeIcon.asCSSSelector(passed ? Codicon.pass : Codicon.error)}.chat-wp-tone.${passed ? 'positive' : 'negative'}`,
			{ role: 'img', 'aria-label': passed ? localize('chat.workPresentation.passed', "Passed") : localize('chat.workPresentation.failed', "Failed") });
		const caption = (text: string, tone = '') => dom.$(`span.chat-wp-media-caption${tone}`, undefined, text);
		const verdict = dom.$('.chat-wp-decision', undefined, dom.$('.chat-wp-title', undefined, result(checks.every(check => check.passed))),
			dom.$('div', undefined, dom.$('.chat-wp-title', { role: 'heading', 'aria-level': '3' }, presentation.solution), caption(presentation.title)));
		const rows = checks.map(({ title, passed, start, expected, found }) => {
			const values = passed ? caption(expected) : dom.$('.chat-wp-summary', undefined,
				caption(localize('chat.workPresentation.expected', "Expected")), caption(expected),
				caption(localize('chat.workPresentation.found', "Found")), caption(found, '.chat-wp-tone.negative'));
			return dom.$('button.chat-wp-tab.chat-wp-summary.chat-wp-check', { onclick: () => { seek(start); play(); } }, result(passed),
				dom.$(passed ? '.chat-wp-header' : 'div', undefined, dom.$('span', undefined, title), values));
		});
		const actions = dom.$('.chat-wp-actions');
		presentation.actions.forEach((action, index) => this.renderActionButton(actions, action, index, true, store));
		dom.append(this.visualContainer, dom.$('.chat-wp.layout-test', undefined, recording, dom.$('.chat-wp-variant-panel', undefined,
			verdict, dom.$('.chat-wp-disclosures', undefined, ...rows), dom.$('.chat-wp-variant-actions', undefined, actions))));

		let frame = 0;
		const update = () => {
			// The recording goes on for a moment after the last check.
			const time = Math.min(next ?? video.currentTime, duration);
			slider.valueAsNumber = time;
			slider.style.background = `linear-gradient(to right, transparent ${time / duration * 100}%, color-mix(in srgb, var(--vscode-editorWidget-background) 55%, transparent) 0)`;
			position.textContent = slider.ariaValueText = `${formatWorkPresentationTime(time)} / ${formatWorkPresentationTime(duration)}`;
			toggle.ariaLabel = video.paused ? localize('chat.workPresentation.play', "Play") : localize('chat.workPresentation.pause', "Pause");
			toggle.className = `chat-wp-icon-button ${ThemeIcon.asClassName(video.paused ? Codicon.play : Codicon.debugPause)}`;
			rows.forEach((row, index) => row.ariaCurrent = String(checks[index].start <= time && time < checks[index].end));
			video.cancelVideoFrameCallback(frame);
			frame = video.requestVideoFrameCallback(update);
		};
		update();
	}

	/** Card: leads with the visuals, one at a time, and keeps the details collapsed. */
	private renderCard(root: HTMLElement, presentation: IWorkPresentation, store: DisposableStore): void {
		this.renderSummary(root, presentation);
		if (presentation.variants.length) {
			this.renderVariantTabs(root, presentation, store);
		}
		this.renderGallery(root, presentation.media, store, localize('chat.workPresentation.visuals', "Visuals"));
		this.renderMetrics(root, presentation);
		this.renderOpenItems(root, presentation, store);
		const disclosures = dom.append(root, dom.$('.chat-wp-disclosures'));
		this.renderDisclosure(disclosures, localize('chat.workPresentation.whatChanged', "What changed ({0})", presentation.changes.length), presentation.changes, 'changes', store);
		this.renderDisclosure(disclosures, localize('chat.workPresentation.notes', "Worth knowing ({0})", presentation.notes.length), presentation.notes, 'notes', store);
		this.renderFooter(root, presentation, store, { includeVariantActions: true });
	}

	/** Variants in the card layout: one at a time, each with its own visuals. */
	private renderVariantTabs(root: HTMLElement, presentation: IWorkPresentation, store: DisposableStore): void {
		const container = dom.append(root, dom.$('.chat-wp-variant-tabs'));
		const tablist = dom.append(container, dom.$('.chat-wp-tabs'));
		tablist.setAttribute('role', 'tablist');
		tablist.setAttribute('aria-label', localize('chat.workPresentation.options', "Options"));
		const panel = dom.append(container, dom.$('.chat-wp-variant-panel'));
		panel.id = `chat-wp-variant-panel-${generateUuid()}`;
		panel.setAttribute('role', 'tabpanel');
		const panelStore = store.add(new DisposableStore());
		const tabs = presentation.variants.map((variant, index) => {
			const tab = dom.append(tablist, dom.$<HTMLButtonElement>('button.chat-wp-tab'));
			tab.type = 'button';
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-controls', panel.id);
			dom.append(tab, dom.$('span.chat-wp-variant-id')).textContent = variant.id;
			dom.append(tab, dom.$('span')).textContent = variant.title;
			store.add(dom.addDisposableListener(tab, dom.EventType.CLICK, () => select(index)));
			return tab;
		});
		store.add(dom.addDisposableListener(tablist, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			const current = tabs.indexOf(event.target as HTMLButtonElement);
			const delta = keyboardEvent.equals(KeyCode.RightArrow) ? 1 : keyboardEvent.equals(KeyCode.LeftArrow) ? -1 : 0;
			if (delta && current >= 0) {
				dom.EventHelper.stop(event, true);
				const next = (current + delta + tabs.length) % tabs.length;
				select(next);
				tabs[next].focus();
			}
		}));
		const select = (index: number) => {
			tabs.forEach((tab, tabIndex) => {
				tab.setAttribute('aria-selected', String(tabIndex === index));
				tab.tabIndex = tabIndex === index ? 0 : -1;
			});
			panelStore.clear();
			dom.clearNode(panel);
			const variant = presentation.variants[index];
			panel.setAttribute('aria-label', localize('chat.workPresentation.variantLabel', "Option {0}: {1}", variant.id, variant.title));
			if (variant.summary) {
				dom.append(panel, dom.$('.chat-wp-variant-summary')).textContent = variant.summary;
			}
			this.renderGallery(panel, variant.media, panelStore, variant.title);
			this.onDidChangeHeight();
		};
		select(0);
	}

	/** Compare: before and after, or every variant, side by side. */
	private renderCompare(root: HTMLElement, presentation: IWorkPresentation, store: DisposableStore): void {
		this.renderSummary(root, presentation);
		if (presentation.variants.length) {
			this.renderVariantGrid(root, presentation, store, true);
			// Visuals that apply to every option, such as the state before any of them.
			this.renderGallery(root, presentation.media, store, localize('chat.workPresentation.sharedVisuals', "Visuals for all options"));
		} else {
			const before = presentation.media.filter(media => media.role === 'before');
			const after = presentation.media.filter(media => media.role === 'after');
			const other = presentation.media.filter(media => !media.role);
			if (before.length && after.length) {
				const grid = dom.append(root, dom.$('.chat-wp-columns'));
				const views: WorkPresentationMediaView[] = [];
				for (const [label, items, role] of [[localize('chat.workPresentation.before', "Before"), before, 'before'], [localize('chat.workPresentation.after', "After"), after, 'after']] as const) {
					const column = dom.append(grid, dom.$(`.chat-wp-compare-column.${role}`));
					column.setAttribute('role', 'group');
					column.setAttribute('aria-label', label);
					const header = dom.append(column, dom.$('.chat-wp-compare-header'));
					dom.append(header, dom.$(`span.chat-wp-role-dot.${role}`)).setAttribute('aria-hidden', 'true');
					dom.append(header, dom.$('span')).textContent = label;
					for (const media of items) {
						const view = this.createMediaView(media, store, { showLabel: items.length > 1 });
						views.push(view);
						column.appendChild(view.element);
					}
				}
				this.renderPlayTogether(root, views, store);
			} else {
				other.unshift(...before, ...after);
			}
			if (other.length) {
				const grid = dom.append(root, dom.$('.chat-wp-columns.auto'));
				for (const media of other) {
					grid.appendChild(this.createMediaView(media, store, { showLabel: true }).element);
				}
			}
		}
		this.renderMetrics(root, presentation);
		this.renderOpenItems(root, presentation, store);
		const disclosures = dom.append(root, dom.$('.chat-wp-disclosures'));
		this.renderDisclosure(disclosures, localize('chat.workPresentation.whatChanged', "What changed ({0})", presentation.changes.length), presentation.changes, 'changes', store);
		this.renderDisclosure(disclosures, localize('chat.workPresentation.notes', "Worth knowing ({0})", presentation.notes.length), presentation.notes, 'notes', store);
		this.renderFooter(root, presentation, store, { includeVariantActions: false });
	}

	//#endregion

	//#region Actions

	private runAction(action: IWorkPresentationAction): void {
		const widget = this.chatWidgetService.getWidgetBySessionResource(this.chatSessionResource);
		if (!widget) {
			return;
		}
		status(localize('chat.workPresentation.sent', "Sent: {0}", action.label));
		widget.acceptInput(action.prompt);
	}

	/** Sends the user's choices on the open items as one message. */
	private sendDecisions(presentation: IWorkPresentation, choices: readonly (number | undefined)[]): void {
		const widget = this.chatWidgetService.getWidgetBySessionResource(this.chatSessionResource);
		const count = choices.filter(choice => choice !== undefined).length;
		if (!widget || this.decision.get() || !count) {
			return;
		}
		status(localize('chat.workPresentation.decisionsSent', "Sent decisions on {0} of {1} open items", count, presentation.openItems.length));
		widget.acceptInput(toWorkPresentationDecisionsMessage(presentation, choices));
	}

	/** Adds a comment on a recording's timeline to the chat input, with the frame it refers to. */
	private addTimelineComment(media: IWorkPresentationMedia, comment: IWorkPresentationTimelineComment, frame: IWorkPresentationFrame | undefined): void {
		const widget = this.chatWidgetService.getWidgetBySessionResource(this.chatSessionResource);
		if (!widget) {
			return;
		}
		const time = formatWorkPresentationTime(comment.time);
		if (frame) {
			widget.attachmentModel.addContext({
				kind: 'image',
				id: generateUuid(),
				name: frame.label,
				value: frame.png,
				mimeType: 'image/png',
				isPasted: true,
			});
		}
		const line = localize('chat.workPresentation.timelineCommentLine', "At {0} in \"{1}\": {2}", time, getWorkPresentationMediaLabel(media), comment.text);
		const current = widget.getInput().trim();
		widget.setInput(current ? `${current}\n${line}` : line);
		status(localize('chat.workPresentation.timelineCommentAdded', "Comment at {0} added to the chat input", time));
	}

	private annotate(source: IWorkPresentationAnnotationSource): void {
		const container = this.layoutService.getContainer(dom.getWindow(this.element));
		const active = dom.getWindow(this.element).document.activeElement;
		const annotator = this.instantiationService.createInstance(WorkPresentationAnnotator, source, container, dom.isHTMLElement(active) ? active : undefined);
		this.annotator.value = annotator;
		// A closed annotator disposes itself; drop it so its canvas is not kept until the next annotation.
		annotator.onDidClose(() => {
			if (this.annotator.value === annotator) {
				this.annotator.clearAndLeak();
			}
		});
		annotator.onDidSubmit(annotation => {
			const widget = this.chatWidgetService.getWidgetBySessionResource(this.chatSessionResource);
			if (!widget) {
				return;
			}
			const name = localize('chat.workPresentation.annotationName', "{0} (annotated)", annotation.label);
			widget.attachmentModel.addContext({
				kind: 'image',
				id: generateUuid(),
				name,
				value: annotation.png,
				mimeType: 'image/png',
				isPasted: true,
			});
			if (annotation.note) {
				const current = widget.getInput().trim();
				const line = localize('chat.workPresentation.annotationNote', "About \"{0}\": {1}", annotation.label, annotation.note);
				widget.setInput(current ? `${current}\n${line}` : line);
			}
			widget.focusInput();
			status(localize('chat.workPresentation.annotationAdded', "Added {0} to the chat input", name));
		});
	}

	//#endregion

	//#region Source and context menu

	private registerVisualListeners(presentation: IWorkPresentation): void {
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', localize('chat.workPresentation.label', "Presentation: {0}", presentation.title));
		this._register(dom.addDisposableListener(this.element, dom.EventType.CONTEXT_MENU, event => {
			if ((event.target as HTMLElement).closest('video')) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			this.showContextMenu(new StandardMouseEvent(dom.getWindow(this.element), event));
		}, true));
		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.equals(KeyMod.Shift | KeyCode.F10) || keyboardEvent.equals(KeyCode.ContextMenu)) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				this.showContextMenu();
			}
		}, true));
		// Chat binds Enter to Edit Request wherever no text input has focus, which takes the key before the browser
		// activates a native button or link. They therefore handle Enter here, like Button does for itself.
		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, event => {
			const target = event.target;
			if ((dom.isHTMLButtonElement(target) || dom.isHTMLAnchorElement(target)) && new StandardKeyboardEvent(event).equals(KeyCode.Enter)) {
				dom.EventHelper.stop(event, true);
				target.click();
			}
		}));
	}

	private showContextMenu(anchor?: StandardMouseEvent): void {
		const editor = this.sourceContainer.hidden ? undefined : this.source.value?.object.editor;
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor ?? this.element,
			getActions: () => [this.sourceAction],
			menuId: editor?.contextMenuId,
			contextKeyService: editor?.contextKeyService,
			menuActionOptions: { arg: editor?.getModel()?.uri },
			onHide: cancelled => {
				if (cancelled) {
					this.focus();
				}
			},
		});
	}

	private showSource(show: boolean): void {
		const state = this.stateCache.get(this.stateKey) ?? { height: 0 };
		state.showingSource = show;
		this.stateCache.set(this.stateKey, state);
		this.applyViewState();
		if (show) {
			this.getSource().onDidRemount();
		}
		this.onDidChangeHeight();
	}

	private applyViewState(): boolean {
		const showSource = !!this.stateCache.get(this.stateKey)?.showingSource || !this.presentation;
		const changed = this.sourceContainer.hidden === showSource;
		if (showSource) {
			this.getSource();
		}
		this.sourceContainer.hidden = !showSource;
		this.visualContainer.hidden = showSource;
		this.sourceAction.checked = showSource;
		return changed;
	}

	private getSource(): CodeBlockPart {
		if (!this.source.value) {
			const source = this.source.value = this.editorPool.get(CodeBlockPart.poolKey(this.data.element.id, this.data.codeBlockIndex));
			source.object.render({ ...this.data, languageId: 'json' }, this.width);
			this.sourceContainer.appendChild(source.object.element);
		}
		return this.source.value.object;
	}

	//#endregion
}

/** Renders work presentation blocks. Contributed by the entries whose chat surfaces show them. */
export const chatWorkPresentationRenderer: IChatWorkPresentationRenderer = {
	createPart: (instantiationService, data, context, editorPool, onDidChangeHeight) => instantiationService.createInstance(ChatWorkPresentationPart, data, context, editorPool, onDidChangeHeight),
	describe: source => {
		const { presentation } = parseWorkPresentation(source);
		return presentation && describeWorkPresentation(presentation);
	},
};
