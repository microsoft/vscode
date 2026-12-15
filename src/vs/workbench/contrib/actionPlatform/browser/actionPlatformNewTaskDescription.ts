/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { applyMarkdownAction, MarkdownAction } from '../common/actionPlatformMarkdownEdit.js';

interface IToolbarAction {
	readonly action: MarkdownAction;
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly key?: string;
	readonly extra?: boolean;
	readonly separatorBefore?: boolean;
}

type DescriptionMode = 'write' | 'preview';

function shortcut(key: string): string {
	return isMacintosh ? `⌘${key}` : `Ctrl+${key}`;
}

function toolbarActions(): IToolbarAction[] {
	return [
		{ action: 'heading', icon: Codicon.textSize, label: localize('actionPlatform.newTask.md.heading', "Heading") },
		{ action: 'bold', icon: Codicon.bold, label: localize('actionPlatform.newTask.md.bold', "Bold"), key: 'B' },
		{ action: 'italic', icon: Codicon.italic, label: localize('actionPlatform.newTask.md.italic', "Italic"), key: 'I' },
		{ action: 'code', icon: Codicon.code, label: localize('actionPlatform.newTask.md.code', "Inline Code") },
		{ action: 'codeBlock', icon: Codicon.fileCode, label: localize('actionPlatform.newTask.md.codeBlock', "Code Block"), extra: true },
		{ action: 'link', icon: Codicon.link, label: localize('actionPlatform.newTask.md.link', "Link"), key: 'K' },
		{ action: 'bulletList', icon: Codicon.listUnordered, label: localize('actionPlatform.newTask.md.bullets', "Bulleted List"), separatorBefore: true },
		{ action: 'numberedList', icon: Codicon.listOrdered, label: localize('actionPlatform.newTask.md.numbers', "Numbered List"), extra: true },
		{ action: 'quote', icon: Codicon.quote, label: localize('actionPlatform.newTask.md.quote', "Quote"), extra: true },
		{ action: 'taskList', icon: Codicon.tasklist, label: localize('actionPlatform.newTask.md.tasks', "Task List"), extra: true },
	];
}

/**
 * Markdown description field with Write and Preview tabs and a formatting toolbar; the text stays the original Markdown.
 */
export class NewTaskDescriptionEditor extends Disposable {

	readonly element: HTMLElement;
	readonly textarea: HTMLTextAreaElement;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange = this._onDidChange.event;

	private readonly preview: HTMLElement;
	private readonly toolbar: HTMLElement;
	private readonly writeTab: HTMLButtonElement;
	private readonly previewTab: HTMLButtonElement;
	private readonly toolbarButtons: HTMLButtonElement[] = [];
	private readonly rendered = this._register(new MutableDisposable<IDisposable>());
	private mode: DescriptionMode = 'write';

	constructor(
		parent: HTMLElement,
		value: string,
		private readonly hoverService: IHoverService,
		private readonly markdownRenderer: IMarkdownRendererService,
	) {
		super();

		this.element = append(parent, $('.ap-nt-editor'));

		const head = append(this.element, $('.ap-nt-editor-head'));
		const tabs = append(head, $('.ap-nt-tabs'));

		tabs.setAttribute('role', 'tablist');
		this.writeTab = this.tab(tabs, localize('actionPlatform.newTask.write', "Write"), 'write');
		this.previewTab = this.tab(tabs, localize('actionPlatform.newTask.preview', "Preview"), 'preview');
		this.toolbar = append(head, $('.ap-nt-toolbar'));
		this.toolbar.setAttribute('role', 'toolbar');
		this.toolbar.setAttribute('aria-label', localize('actionPlatform.newTask.formatting', "Formatting"));
		this.renderToolbar();

		this.textarea = append(this.element, $<HTMLTextAreaElement>('textarea.ap-nt-textarea'));
		this.textarea.id = 'ap-nt-description';
		this.textarea.placeholder = localize('actionPlatform.newTask.descriptionPlaceholder', "Describe the outcome you want to achieve...");
		this.textarea.value = value;
		this.textarea.setAttribute('role', 'tabpanel');
		this._register(addDisposableListener(this.textarea, EventType.INPUT, () => this._onDidChange.fire(this.textarea.value)));
		this._register(addDisposableListener(this.textarea, EventType.KEY_DOWN, e => this.onKeyDown(e)));

		this.preview = append(this.element, $('.ap-nt-preview'));
		this.preview.setAttribute('role', 'tabpanel');
		this.setMode('write');
	}

	get value(): string {
		return this.textarea.value;
	}

	focus(): void {
		if (this.mode === 'write') {
			this.textarea.focus();
		} else {
			this.previewTab.focus();
		}
	}

	private tab(container: HTMLElement, label: string, mode: DescriptionMode): HTMLButtonElement {
		const tab = append(container, $<HTMLButtonElement>('button.ap-nt-tab'));

		tab.type = 'button';
		tab.textContent = label;
		tab.setAttribute('role', 'tab');
		this._register(addDisposableListener(tab, EventType.CLICK, () => this.setMode(mode)));

		return tab;
	}

	private setMode(mode: DescriptionMode): void {
		this.mode = mode;

		const writing = mode === 'write';

		this.writeTab.classList.toggle('active', writing);
		this.previewTab.classList.toggle('active', !writing);
		this.writeTab.setAttribute('aria-selected', String(writing));
		this.previewTab.setAttribute('aria-selected', String(!writing));
		this.writeTab.tabIndex = writing ? 0 : -1;
		this.previewTab.tabIndex = writing ? -1 : 0;
		this.textarea.hidden = !writing;
		this.preview.hidden = writing;
		this.toolbar.classList.toggle('disabled', !writing);

		for (const button of this.toolbarButtons) {
			button.disabled = !writing;
		}

		if (!writing) {
			this.renderPreview();
		}
	}

	private renderPreview(): void {
		this.preview.textContent = '';

		if (!this.textarea.value.trim()) {
			append(this.preview, $('.ap-nt-muted')).textContent = localize('actionPlatform.newTask.nothingToPreview', "Nothing to preview.");
			this.rendered.clear();

			return;
		}

		const rendered = this.markdownRenderer.render(new MarkdownString(this.textarea.value));

		this.rendered.value = rendered;
		rendered.element.classList.add('ap-nt-markdown');
		this.preview.appendChild(rendered.element);
	}

	private renderToolbar(): void {
		for (const item of toolbarActions()) {
			if (item.separatorBefore) {
				append(this.toolbar, $('span.ap-nt-toolbar-separator'));
			}

			const label = item.key ? localize('actionPlatform.newTask.md.withShortcut', "{0} ({1})", item.label, shortcut(item.key)) : item.label;
			const button = append(this.toolbar, $<HTMLButtonElement>(`button.ap-nt-icon-button${item.extra ? '.ap-nt-extra' : ''}`));

			button.type = 'button';
			button.setAttribute('aria-label', label);
			this.toolbarButtons.push(button);
			append(button, $(`span${ThemeIcon.asCSSSelector(item.icon)}`));
			this._register(this.hoverService.setupDelayedHover(button, { content: label }));
			this._register(addDisposableListener(button, EventType.MOUSE_DOWN, e => e.preventDefault()));
			this._register(addDisposableListener(button, EventType.CLICK, () => this.apply(item.action)));
		}

		const more = append(this.toolbar, $<HTMLButtonElement>('button.ap-nt-icon-button.ap-nt-more'));
		const label = localize('actionPlatform.newTask.md.more', "More Formatting");

		more.type = 'button';
		more.setAttribute('aria-label', label);
		more.setAttribute('aria-expanded', 'false');
		append(more, $(`span${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`));
		this._register(this.hoverService.setupDelayedHover(more, { content: label }));
		this._register(addDisposableListener(more, EventType.CLICK, () => {
			const expanded = this.toolbar.classList.toggle('expanded');

			more.setAttribute('aria-expanded', String(expanded));
		}));
	}

	private onKeyDown(e: KeyboardEvent): void {
		const modifier = isMacintosh ? e.metaKey : e.ctrlKey;

		if (!modifier || e.altKey || e.shiftKey) {
			return;
		}

		const action = ({ b: 'bold', i: 'italic', k: 'link' } as const)[e.key.toLowerCase() as 'b' | 'i' | 'k'];

		if (action) {
			e.preventDefault();
			e.stopPropagation();
			this.apply(action);
		}
	}

	private apply(action: MarkdownAction): void {
		const area = this.textarea;
		const edit = applyMarkdownAction(action, area.value, area.selectionStart, area.selectionEnd);

		area.focus();
		area.value = edit.text;
		area.setSelectionRange(edit.selectionStart, edit.selectionEnd);
		this._onDidChange.fire(area.value);
	}
}
