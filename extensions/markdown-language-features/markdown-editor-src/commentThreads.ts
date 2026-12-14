/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EditorView, OffsetRange } from '@vscode/markdown-editor';
import { Disposable, autorun, observableValue, type IObservable } from '@vscode/observables';
import type { MarkdownEditorComment, MarkdownEditorCommentAction, MarkdownEditorCommentReaction, MarkdownEditorCommentThread } from '../src/preview/markdownEditorProtocol';
import './commentThreads.css';

/** A comment thread of the document, anchored to a range of the editor text. */
export interface CommentThread extends Omit<MarkdownEditorCommentThread, 'start' | 'endExclusive'> {
	readonly range: OffsetRange;
}

/** Runs an action of a thread in the workbench, with the text of a reply or of a comment being edited. */
export type RunCommentAction = (actionId: string, text: string | undefined) => Promise<void>;

/** Vertical gap between stacked cards. */
const CARD_GAP = 8;
/** Inset of each card's right edge from the editor's right edge. */
const RIGHT_INSET = 12;
/** The width of an expanded card, as in commentThreads.css. */
const CARD_WIDTH = 340;
/** The narrowest editor that makes room for the cards beside the text, rather than showing them over it. */
const MIN_WIDTH_FOR_MARGIN = 760;
/** The space above and below a docked card. */
const DOCK_GAP = 8;

/**
 * Shows the comment threads of the document beside the text they are about, in cards that look and work like the
 * floating comment widget of the code editor: the comments of a thread with their authors and actions, the thread's
 * actions, and a reply box. A thread can be collapsed into a badge. The text a thread is about is highlighted.
 */
export class CommentThreadsView extends Disposable {
	readonly #view: EditorView;
	readonly #marginHost: HTMLElement;
	readonly #runAction: RunCommentAction;
	readonly #layer: HTMLElement;
	readonly #rangeLayer: HTMLElement;
	readonly #threads = observableValue<readonly CommentThread[]>('commentThreads', []);
	readonly #cards = new Map<string, ThreadCard>();
	/** Threads the user expanded or collapsed, which keep that state over updates from the workbench. */
	readonly #collapsedOverrides = new Map<string, boolean>();
	readonly #resizeObserver: ResizeObserver;
	#pendingRevealId: string | undefined;

	/**
	 * @param marginHost The element around the editor that makes room for the cards beside the text, by its padding.
	 */
	constructor(view: EditorView, marginHost: HTMLElement, runAction: RunCommentAction) {
		super();
		this.#view = view;
		this.#marginHost = marginHost;
		this.#runAction = runAction;

		this.#rangeLayer = document.createElement('div');
		this.#rangeLayer.className = 'md-thread-ranges';
		this.#rangeLayer.setAttribute('aria-hidden', 'true');
		this.#layer = document.createElement('div');
		this.#layer.className = 'md-threads';
		view.overlayContainer.append(this.#rangeLayer, this.#layer);
		this._register({
			dispose: () => {
				for (const card of this.#cards.values()) {
					card.dispose();
				}
				this.#cards.clear();
				this.#layer.remove();
				this.#rangeLayer.remove();
				marginHost.style.paddingRight = '';
			},
		});

		// Cards grow and shrink, such as when a reply is typed, which moves the cards below them.
		this.#resizeObserver = new ResizeObserver(() => this.#layout());
		this.#resizeObserver.observe(view.element);
		this.#resizeObserver.observe(marginHost);
		this._register({ dispose: () => this.#resizeObserver.disconnect() });

		this._register(autorun(reader => {
			const threads = this.#threads.read(reader);
			this.#reconcile(threads);
			for (const card of this.#cards.values()) {
				card.rects.read(reader);
			}
			this.#layout();
		}));
	}

	setThreads(threads: readonly CommentThread[]): void {
		this.#threads.set(threads, undefined);
	}

	reveal(id: string): void {
		this.#collapsedOverrides.set(id, false);
		this.#cards.get(id)?.setCollapsed(false);
		this.#pendingRevealId = id;
		this.#layout();
	}

	#reconcile(threads: readonly CommentThread[]): void {
		const ids = new Set(threads.map(thread => thread.id));
		for (const [id, card] of this.#cards) {
			if (!ids.has(id)) {
				this.#resizeObserver.unobserve(card.element);
				card.dispose();
				this.#cards.delete(id);
				this.#collapsedOverrides.delete(id);
			}
		}
		for (const thread of threads) {
			let card = this.#cards.get(thread.id);
			if (!card) {
				card = new ThreadCard(this.#view, thread.range, this.#runAction, collapsed => {
					this.#collapsedOverrides.set(thread.id, collapsed);
					this.#layout();
				});
				this.#layer.appendChild(card.element);
				this.#rangeLayer.appendChild(card.rangeElement);
				this.#resizeObserver.observe(card.element);
				this.#cards.set(thread.id, card);
			} else if (!card.range.equals(thread.range)) {
				card.setRange(thread.range);
			}
			card.update(thread, this.#collapsedOverrides.get(thread.id) ?? thread.collapsed);
		}
	}

	/**
	 * Narrows the text while threads are expanded, so that their cards sit beside it rather than over it, like comments
	 * in the margin of a document. A narrow editor keeps the whole width for the text.
	 */
	#reserveMargin(scale: number): void {
		const element = this.#marginHost;
		const reserved = parseFloat(element.style.paddingRight) || 0;
		const hasExpandedThread = [...this.#cards.values()].some(card => !card.collapsed);
		// The client width includes the padding, so it doesn't change with the margin.
		const margin = hasExpandedThread && element.clientWidth >= MIN_WIDTH_FOR_MARGIN ? Math.ceil(CARD_WIDTH * scale) + 2 * RIGHT_INSET : 0;
		if (margin !== reserved) {
			element.style.paddingRight = margin ? `${margin}px` : '';
		}
	}

	/**
	 * Lays out the cards like the floating comment widget of the code editor: beside the text when the editor has room for
	 * them, and otherwise docked below the text they are about, in space that the editor makes there.
	 */
	#layout(): void {
		const transform = this.#view.coordinateSpace.capture();
		const scale = transform.toClientRect({ left: 0, top: 0, width: 100, height: 0 }).width / 100 || 1;
		this.#reserveMargin(scale);
		const host = this.#marginHost;
		const docked = host.clientWidth < MIN_WIDTH_FOR_MARGIN;
		const hostRect = host.getBoundingClientRect();
		// The host isn't zoomed with the editor's content, so its edge is converted into the cards' coordinates.
		const rightEdge = transform.toLocalPoint({ x: hostRect.left + host.clientLeft + host.clientWidth - RIGHT_INSET, y: hostRect.top }).x;
		const placed: { card: ThreadCard; y: number }[] = [];
		for (const card of this.#cards.values()) {
			card.element.style.setProperty('--md-thread-available-width', `${Math.max(0, rightEdge)}px`);
			const rects = card.rects.get();
			card.layoutRange(rects);
			card.setDocked(docked && !card.collapsed && rects.length > 0, this.#layer);
			if (card.docked) {
				continue;
			}
			if (rects.length === 0) {
				card.element.style.visibility = 'hidden';
				continue;
			}
			card.element.style.visibility = '';
			placed.push({ card, y: Math.min(...rects.map(rect => rect.y)) });
		}
		placed.sort((a, b) => a.y - b.y);
		let previousBottom = -Infinity;
		for (const { card, y } of placed) {
			const top = Math.max(y, previousBottom + CARD_GAP);
			card.element.style.left = `${rightEdge - card.element.offsetWidth}px`;
			card.element.style.top = `${top}px`;
			previousBottom = top + card.element.offsetHeight;
		}

		const revealed = this.#pendingRevealId !== undefined ? this.#cards.get(this.#pendingRevealId) : undefined;
		if (revealed && revealed.element.style.visibility !== 'hidden') {
			this.#pendingRevealId = undefined;
			revealed.element.scrollIntoView({ block: 'center', inline: 'nearest' });
			revealed.focus();
		}
	}
}

type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

class ThreadCard {
	readonly element: HTMLElement;
	readonly rangeElement: HTMLElement;
	#range: OffsetRange;
	#rects: IObservable<readonly Rect[]>;
	readonly #disposables: (() => void)[] = [];
	readonly #header: HTMLElement;
	readonly #title: HTMLElement;
	readonly #headerActions: HTMLElement;
	readonly #body: HTMLElement;
	readonly #reply: HTMLElement;
	readonly #replyInput: HTMLTextAreaElement;
	readonly #replyActions: HTMLElement;
	readonly #badge: HTMLButtonElement;
	readonly #error: HTMLElement;
	/** Drafts of comments being edited, by comment id, which survive updates of the thread. */
	readonly #editDrafts = new Map<string, string>();
	#thread: CommentThread | undefined;
	#fingerprint: string | undefined;
	/** The view zone that the card is docked in. */
	#dock: { readonly layer: HTMLElement; dispose(): void } | undefined;
	#collapsed = false;
	#busy = false;
	readonly #view: EditorView;
	readonly #runAction: RunCommentAction;
	readonly #onDidToggleCollapsed: (collapsed: boolean) => void;

	constructor(view: EditorView, range: OffsetRange, runAction: RunCommentAction, onDidToggleCollapsed: (collapsed: boolean) => void) {
		this.#view = view;
		this.#runAction = runAction;
		this.#onDidToggleCollapsed = onDidToggleCollapsed;
		this.#range = range;
		this.#rects = view.rangeRects(range);

		this.rangeElement = document.createElement('div');
		this.rangeElement.className = 'md-thread-range';

		this.element = document.createElement('div');
		this.element.className = 'md-thread';
		this.element.setAttribute('role', 'region');

		this.#badge = button('md-thread-badge', 'Expand comment thread');
		this.#badge.addEventListener('click', () => this.#toggleCollapsed(false));

		this.#header = div('md-thread-header');
		this.#title = div('md-thread-title');
		this.#headerActions = div('md-thread-actions');
		this.#header.append(this.#title, this.#headerActions);

		this.#body = div('md-thread-comments');

		this.#reply = div('md-thread-reply');
		this.#replyInput = document.createElement('textarea');
		this.#replyInput.className = 'md-thread-input';
		this.#replyInput.rows = 1;
		this.#replyInput.placeholder = 'Reply…';
		this.#replyInput.setAttribute('aria-label', 'Reply');
		this.#replyActions = div('md-thread-reply-actions');
		this.#reply.append(this.#replyInput, this.#replyActions);
		this.#listen(this.#replyInput, 'input', () => {
			autoSize(this.#replyInput);
			this.#renderReplyActions();
		});
		this.#listen(this.#replyInput, 'focus', () => this.#updateReplyExpanded());
		this.#listen(this.#replyInput, 'blur', () => this.#updateReplyExpanded());
		this.#listen(this.#replyInput, 'keydown', (event: KeyboardEvent) => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				const primary = this.#thread?.replyActions.find(action => action.enabled);
				if (primary) {
					this.#run(primary, this.#replyInput.value, () => this.#clearReply());
				}
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.#clearReply();
				this.#view.focus();
			}
		});

		this.#error = div('md-thread-error');
		this.#error.setAttribute('role', 'alert');

		this.element.append(this.#badge, this.#header, this.#body, this.#reply, this.#error);

		// The card is outside the document: keep its keys, clicks and text input away from the editor.
		for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'click', 'dblclick', 'paste', 'copy', 'cut', 'beforeinput', 'input']) {
			this.#listen(this.element, type, (event: Event) => event.stopPropagation());
		}
		this.#listen(this.#body, 'click', (event: MouseEvent) => {
			const link = (event.target as Element | null)?.closest('a');
			const actionId = link?.closest<HTMLElement>('.md-thread-body')?.dataset.openLinkAction;
			if (link) {
				event.preventDefault();
				const href = link.getAttribute('data-href');
				if (actionId && href) {
					this.#runAction(actionId, href).catch(() => { });
				}
			}
		});
		const suspension = view.suspendEditContextWhileFocused(this.element);
		this.#disposables.push(() => suspension.dispose());
		this.#listen(this.element, 'mouseenter', () => this.rangeElement.classList.add('md-thread-range-active'));
		this.#listen(this.element, 'mouseleave', () => this.rangeElement.classList.remove('md-thread-range-active'));
	}

	get range(): OffsetRange {
		return this.#range;
	}

	/** The rectangles of the text the thread is about. */
	get rects(): IObservable<readonly Rect[]> {
		return this.#rects;
	}

	/** Moves the card to the range its thread is about now, such as after an edit before it. */
	setRange(range: OffsetRange): void {
		this.#range = range;
		this.#rects = this.#view.rangeRects(range);
		if (this.#dock) {
			// The space follows the range: it is made again after the block that the range now ends in.
			const layer = this.#dock.layer;
			this.setDocked(false, layer);
			this.setDocked(true, layer);
		}
	}

	get docked(): boolean {
		return !!this.#dock;
	}

	/**
	 * Docks the card below the block that its thread ends in, in a view zone of the editor that is as tall as the card,
	 * or moves it back to the layer of floating cards.
	 */
	setDocked(docked: boolean, layer: HTMLElement): void {
		if (docked === !!this.#dock) {
			return;
		}
		if (!docked) {
			this.#dock!.dispose();
			this.#dock = undefined;
			this.element.classList.remove('md-thread-docked');
			layer.append(this.element);
			return;
		}
		const zoneNode = div('md-thread-zone');
		const height = observableValue<number>('commentThreadZoneHeight', 0);
		const zone = this.#view.addViewZone({ afterOffset: Math.max(this.#range.start, this.#range.endExclusive - 1), height, domNode: zoneNode });
		this.element.classList.add('md-thread-docked');
		this.element.style.left = '';
		this.element.style.top = '';
		this.element.style.visibility = '';
		zoneNode.append(this.element);
		const updateHeight = () => height.set(this.element.offsetHeight + 2 * DOCK_GAP, undefined);
		const resizeObserver = new ResizeObserver(updateHeight);
		resizeObserver.observe(this.element);
		updateHeight();
		this.#dock = {
			layer,
			dispose: () => {
				resizeObserver.disconnect();
				zone.dispose();
				zoneNode.remove();
			},
		};
	}

	update(thread: CommentThread, collapsed: boolean): void {
		// Threads are sent again whenever the workbench's comments change. Rebuilding a card that didn't change would close
		// its menus and lose what the user is pointing at.
		const { range: _range, ...data } = thread;
		const fingerprint = JSON.stringify(data);
		if (fingerprint === this.#fingerprint) {
			this.setCollapsed(collapsed);
			return;
		}
		this.#fingerprint = fingerprint;
		this.#thread = thread;
		this.element.classList.toggle('md-thread-resolved', thread.state === 'resolved');
		this.rangeElement.classList.toggle('md-thread-range-resolved', thread.state === 'resolved');
		this.element.setAttribute('aria-label', thread.label ?? `Comment thread by ${thread.comments[0]?.author ?? 'unknown'}`);

		this.#badge.replaceChildren(codicon('comment'), text('md-thread-badge-count', String(thread.comments.length)));
		this.#title.replaceChildren(codicon('comment'), text('md-thread-title-label', thread.label ?? 'Discussion'));

		this.#headerActions.replaceChildren(...this.#renderActions(thread.actions), this.#actionButton({ id: '', label: 'Close', icon: 'close', inline: true, enabled: true }, () => this.#toggleCollapsed(true)));

		const focusedEdit = this.element.ownerDocument.activeElement instanceof HTMLTextAreaElement && this.#body.contains(this.element.ownerDocument.activeElement)
			? this.element.ownerDocument.activeElement.dataset.commentId
			: undefined;
		this.#body.replaceChildren(...thread.comments.map(comment => this.#renderComment(comment)));
		if (focusedEdit) {
			this.#body.querySelector<HTMLTextAreaElement>(`textarea[data-comment-id="${CSS.escape(focusedEdit)}"]`)?.focus();
		}

		this.#reply.style.display = thread.replyActions.length ? '' : 'none';
		this.#renderReplyActions();
		this.setCollapsed(collapsed);
	}

	get collapsed(): boolean {
		return this.#collapsed;
	}

	setCollapsed(collapsed: boolean): void {
		this.#collapsed = collapsed;
		this.element.classList.toggle('md-thread-collapsed', collapsed);
	}

	focus(): void {
		(this.#collapsed ? this.#badge : this.#replyInput.offsetParent ? this.#replyInput : this.element).focus();
	}

	layoutRange(rects: readonly Rect[]): void {
		this.rangeElement.replaceChildren(...rects.map(rect => {
			const element = div('md-thread-range-rect');
			element.style.left = `${rect.x}px`;
			element.style.top = `${rect.y}px`;
			element.style.width = `${Math.max(rect.width, 2)}px`;
			element.style.height = `${rect.height}px`;
			return element;
		}));
	}

	dispose(): void {
		this.#dock?.dispose();
		this.#dock = undefined;
		for (const dispose of this.#disposables) {
			dispose();
		}
		this.element.remove();
		this.rangeElement.remove();
	}

	#toggleCollapsed(collapsed: boolean): void {
		this.setCollapsed(collapsed);
		this.#onDidToggleCollapsed(collapsed);
		if (!collapsed) {
			this.focus();
		}
	}

	#renderComment(comment: MarkdownEditorComment): HTMLElement {
		const element = div('md-thread-comment');
		element.tabIndex = -1;

		const avatar = div('md-thread-avatar');
		if (comment.authorIcon) {
			const image = document.createElement('img');
			image.src = comment.authorIcon;
			image.alt = '';
			image.addEventListener('error', () => image.replaceWith(codicon('account')), { once: true });
			avatar.appendChild(image);
		} else {
			avatar.appendChild(codicon('account'));
		}

		const header = div('md-thread-comment-header');
		header.append(text('md-thread-author', comment.author));
		const timestamp = formatTimestamp(comment.timestamp);
		if (timestamp) {
			const time = text('md-thread-timestamp', timestamp);
			time.title = new Date(comment.timestamp!).toLocaleString();
			header.append(time);
		}

		const actions = div('md-thread-comment-actions');
		const picker = this.#renderReactionPicker(comment);
		// Like the comment widget: without reactions to show, the picker precedes the comment's actions.
		if (picker && !comment.reactions.length) {
			actions.append(picker);
		}
		actions.append(...this.#renderActions(comment.actions));

		element.append(avatar, header, actions);

		if (comment.editActions) {
			const editor = document.createElement('textarea');
			editor.className = 'md-thread-input';
			editor.dataset.commentId = comment.id;
			editor.value = this.#editDrafts.get(comment.id) ?? comment.body;
			editor.setAttribute('aria-label', 'Edit comment');
			editor.addEventListener('input', () => {
				this.#editDrafts.set(comment.id, editor.value);
				autoSize(editor);
			});
			const editActions = div('md-thread-reply-actions');
			editActions.append(...comment.editActions.map((action, index) => this.#actionButton(action, () => this.#run(action, editor.value, () => this.#editDrafts.delete(comment.id)), index === 0 ? 'primary' : 'secondary')));
			const container = div('md-thread-edit');
			container.append(editor, editActions);
			element.append(container);
			requestAnimationFrame(() => autoSize(editor));
		} else {
			this.#editDrafts.delete(comment.id);
			const body = div('md-thread-body');
			body.dataset.openLinkAction = comment.openLinkActionId;
			body.append(...parseRenderedBody(comment.renderedBody));
			element.append(body);
		}
		if (comment.reactions.length) {
			element.append(this.#renderReactions(comment, picker));
		}
		return element;
	}

	/** Like the comment widget: the reactions that someone gave, followed by the picker. */
	#renderReactions(comment: MarkdownEditorComment, picker: HTMLElement | undefined): HTMLElement {
		const container = div('md-thread-reactions');
		for (const reaction of comment.reactions) {
			const element = button('md-thread-reaction', reactionLabel(reaction));
			element.classList.toggle('md-thread-reaction-active', reaction.hasReacted);
			element.append(reactionIcon(reaction), text('md-thread-reaction-count', String(reaction.count)));
			element.disabled = !reaction.toggleActionId;
			element.addEventListener('click', () => this.#toggleReaction(reaction));
			container.append(element);
		}
		if (picker) {
			container.append(picker);
		}
		return container;
	}

	#renderReactionPicker(comment: MarkdownEditorComment): HTMLElement | undefined {
		if (!comment.reactionPicker.length) {
			return undefined;
		}
		const picker = this.#actionButton({ id: '', label: 'Pick Reactions...', icon: 'reactions', inline: true, enabled: true }, () => {
			const menu = div('md-thread-reaction-menu');
			menu.setAttribute('role', 'menu');
			for (const reaction of comment.reactionPicker) {
				const item = button('md-thread-reaction', reaction.label);
				item.setAttribute('role', 'menuitem');
				item.classList.toggle('md-thread-reaction-active', reaction.hasReacted);
				item.append(reactionIcon(reaction));
				item.disabled = !reaction.toggleActionId;
				item.addEventListener('click', () => {
					menu.remove();
					this.#toggleReaction(reaction);
				});
				menu.append(item);
			}
			const onOutside = (event: Event) => {
				if (!menu.contains(event.target as Node)) {
					menu.remove();
					this.element.ownerDocument.removeEventListener('pointerdown', onOutside, true);
				}
			};
			this.element.ownerDocument.addEventListener('pointerdown', onOutside, true);
			picker.after(menu);
			(menu.firstElementChild as HTMLElement | null)?.focus();
		});
		picker.classList.add('md-thread-reaction-picker');
		return picker;
	}

	#toggleReaction(reaction: MarkdownEditorCommentReaction): void {
		if (reaction.toggleActionId) {
			this.#run({ id: reaction.toggleActionId, label: reaction.label, inline: true, enabled: true }, undefined);
		}
	}

	#renderReplyActions(): void {
		const hasText = this.#replyInput.value.trim().length > 0;
		const actions = this.#thread?.replyActions ?? [];
		this.#replyActions.replaceChildren(...actions.map((action, index) => {
			const element = this.#actionButton(action, () => this.#run(action, this.#replyInput.value, () => this.#clearReply()), index === 0 ? 'primary' : 'secondary');
			element.disabled ||= !hasText;
			return element;
		}));
		this.#updateReplyExpanded();
	}

	#updateReplyExpanded(): void {
		const hasText = this.#replyInput.value.trim().length > 0;
		this.#reply.classList.toggle('md-thread-reply-expanded', hasText || this.element.ownerDocument.activeElement === this.#replyInput);
	}

	/** Inline actions as buttons, and the others in a "More Actions" menu. */
	#renderActions(actions: readonly MarkdownEditorCommentAction[]): HTMLElement[] {
		const inline = actions.filter(action => action.inline).map(action => this.#actionButton(action, () => this.#run(action, undefined)));
		const more = actions.filter(action => !action.inline);
		if (!more.length) {
			return inline;
		}
		const moreButton = this.#actionButton({ id: '', label: 'More Actions…', icon: 'ellipsis', inline: true, enabled: true }, () => {
			const menu = div('md-thread-menu');
			menu.setAttribute('role', 'menu');
			for (const action of more) {
				const item = button('md-thread-menu-item', action.label);
				item.textContent = action.label;
				item.setAttribute('role', 'menuitem');
				item.disabled = !action.enabled;
				item.addEventListener('click', () => {
					close();
					this.#run(action, undefined);
				});
				menu.appendChild(item);
			}
			const close = () => {
				menu.remove();
				this.element.ownerDocument.removeEventListener('pointerdown', onOutside, true);
			};
			const onOutside = (event: Event) => {
				if (!menu.contains(event.target as Node)) {
					close();
				}
			};
			this.element.ownerDocument.addEventListener('pointerdown', onOutside, true);
			moreButton.after(menu);
			(menu.firstElementChild as HTMLElement | null)?.focus();
		});
		moreButton.classList.add('md-thread-more');
		return [...inline, moreButton];
	}

	#actionButton(action: MarkdownEditorCommentAction, run: () => void, kind?: 'primary' | 'secondary'): HTMLButtonElement {
		const element = button(kind ? `md-thread-button md-thread-button-${kind}` : 'md-thread-action', action.label);
		if (action.icon && !kind) {
			element.appendChild(codicon(action.icon));
		} else {
			element.textContent = action.label;
		}
		element.disabled = !action.enabled || this.#busy;
		element.addEventListener('click', event => {
			event.preventDefault();
			run();
		});
		return element;
	}

	#run(action: MarkdownEditorCommentAction, text: string | undefined, onDidRun?: () => void): void {
		if (this.#busy || !action.enabled) {
			return;
		}
		this.#setBusy(true);
		this.#error.textContent = '';
		this.#runAction(action.id, text).then(
			() => onDidRun?.(),
			error => { this.#error.textContent = error instanceof Error ? error.message : String(error); },
		).finally(() => this.#setBusy(false));
	}

	#setBusy(busy: boolean): void {
		this.#busy = busy;
		this.element.classList.toggle('md-thread-busy', busy);
		for (const element of this.element.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>('button, textarea')) {
			if (busy) {
				element.dataset.wasDisabled = String(element.disabled);
				element.disabled = true;
			} else if (element.dataset.wasDisabled !== undefined) {
				element.disabled = element.dataset.wasDisabled === 'true';
				delete element.dataset.wasDisabled;
			}
		}
		if (!busy) {
			this.#renderReplyActions();
		}
	}

	#clearReply(): void {
		this.#replyInput.value = '';
		autoSize(this.#replyInput);
		this.#renderReplyActions();
	}

	#listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K | string, listener: (event: HTMLElementEventMap[K]) => void): void {
		target.addEventListener(type, listener as EventListener);
		this.#disposables.push(() => target.removeEventListener(type, listener as EventListener));
	}
}

function div(className: string): HTMLDivElement {
	const element = document.createElement('div');
	element.className = className;
	return element;
}

function text(className: string, content: string): HTMLSpanElement {
	const element = document.createElement('span');
	element.className = className;
	element.textContent = content;
	return element;
}

function button(className: string, label: string): HTMLButtonElement {
	const element = document.createElement('button');
	element.type = 'button';
	element.className = className;
	element.title = label;
	element.setAttribute('aria-label', label);
	return element;
}

function codicon(id: string): HTMLSpanElement {
	const element = document.createElement('span');
	element.className = `codicon codicon-${id}`;
	element.setAttribute('aria-hidden', 'true');
	return element;
}

function autoSize(textarea: HTMLTextAreaElement): void {
	textarea.style.height = 'auto';
	textarea.style.height = `${textarea.scrollHeight}px`;
}

const ALLOWED_ELEMENTS = new Set(['A', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'I', 'IMG', 'LI', 'OL', 'P', 'PRE', 'S', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL', 'INPUT']);
const ALLOWED_ATTRIBUTES = new Set(['class', 'style', 'title', 'alt', 'src', 'width', 'height', 'align', 'data-href', 'data-code', 'type', 'checked', 'disabled', 'colspan', 'rowspan', 'start']);

/**
 * The nodes of a comment body that the workbench rendered and sanitized. It is sanitized again with an allowlist, so
 * that only Markdown output reaches the document: no scripts, frames, forms or event handlers, and images only from
 * `https:` and `data:` URIs.
 */
function parseRenderedBody(html: string): Node[] {
	const parsed = new DOMParser().parseFromString(html, 'text/html').body;
	const sanitize = (element: Element): void => {
		for (const child of [...element.children]) {
			if (!ALLOWED_ELEMENTS.has(child.tagName) || (child.tagName === 'INPUT' && child.getAttribute('type') !== 'checkbox')) {
				child.remove();
				continue;
			}
			for (const attribute of [...child.attributes]) {
				if (!ALLOWED_ATTRIBUTES.has(attribute.name) || (attribute.name === 'src' && !/^(https:|data:image\/)/i.test(attribute.value))) {
					child.removeAttribute(attribute.name);
				}
			}
			if (child.tagName === 'A') {
				child.setAttribute('href', '#');
			}
			sanitize(child);
		}
	};
	sanitize(parsed);
	return [...parsed.childNodes].map(node => document.importNode(node, true));
}

function reactionLabel(reaction: MarkdownEditorCommentReaction): string {
	if (!reaction.hasReacted) {
		return `${reaction.label}: ${reaction.count} reacted`;
	}
	return reaction.count > 1 ? `${reaction.label}: you and ${reaction.count - 1} others reacted` : `${reaction.label}: you reacted`;
}

function reactionIcon(reaction: MarkdownEditorCommentReaction): HTMLElement {
	if (reaction.icon) {
		const image = document.createElement('img');
		image.className = 'md-thread-reaction-icon';
		image.src = reaction.icon;
		image.alt = reaction.label;
		return image;
	}
	return text('md-thread-reaction-label', reaction.label);
}

const relativeTimeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'always' });

function formatTimestamp(timestamp: string | undefined): string | undefined {
	const time = timestamp ? Date.parse(timestamp) : NaN;
	if (Number.isNaN(time)) {
		return undefined;
	}
	const seconds = Math.round((time - Date.now()) / 1000);
	const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
	for (const [unit, unitSeconds] of units) {
		if (Math.abs(seconds) >= unitSeconds) {
			return relativeTimeFormat.format(Math.round(seconds / unitSeconds), unit);
		}
	}
	return 'now';
}
