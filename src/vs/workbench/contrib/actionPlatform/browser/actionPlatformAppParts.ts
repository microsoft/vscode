/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { fromNow } from '../../../../base/common/date.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { localize } from '../../../../nls.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IScopeAccess, Tone } from '../common/actionPlatformApp.js';
import { IPlatformBackend } from '../common/actionPlatformBackend.js';
import { IAppIssuesResult } from './actionPlatformAppIssues.js';
import { IWorkspaceApp } from './actionPlatformWorkspaces.js';

export interface IAppRequestOptions {
	readonly method?: string;
	readonly body?: unknown;
}

export interface IAppPageHost {
	readonly app: IWorkspaceApp;
	access(): IScopeAccess;
	request<T>(path: string, options?: IAppRequestOptions): Promise<T>;
	backend(): IPlatformBackend;
	issues(): Promise<IAppIssuesResult>;
	openUrl(url: string): Promise<void>;
	render(): void;
	focus(focusId: string): void;
	toast(message: string): void;
	openWeb(page: string): Promise<void>;
	copy(text: string): Promise<void>;
	openDocument(path: string, content: string, languageId: string): Promise<void>;
	newTask(description?: string): Promise<void>;
}

export interface IPollResult {
	readonly running: boolean;
	readonly changed: boolean;
	readonly failed: boolean;
}

export interface ILoadable<T> {
	readonly data?: T;
	readonly error?: string;
	readonly loading: boolean;
}

export class AppUi {

	readonly focusTargets = new Map<string, HTMLElement>();

	constructor(private readonly store: DisposableStore, private readonly markdownRenderer: IMarkdownRendererService) { }

	pager(container: HTMLElement, idPrefix: string, page: number, pages: number, go: (page: number) => void): void {
		if (pages <= 1) {
			return;
		}

		const bar = append(container, $('.ap-app-pager'));
		const previous = this.button(bar, '.ap-app-btn.ap-app-btn-small', `${idPrefix}:prev`, localize('actionPlatform.app.previousPage', "Previous"), () => go(page - 1));

		append(bar, $('span.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.pageOf', "Page {0} of {1}", page + 1, pages);

		const next = this.button(bar, '.ap-app-btn.ap-app-btn-small', `${idPrefix}:next`, localize('actionPlatform.app.nextPage', "Next"), () => go(page + 1));

		this.block(previous, page <= 0 ? localize('actionPlatform.app.firstPage', "First page") : undefined);
		this.block(next, page >= pages - 1 ? localize('actionPlatform.app.lastPage', "Last page") : undefined);
	}

	markdown(container: HTMLElement, text: string): HTMLElement {
		const rendered = this.store.add(this.markdownRenderer.render(new MarkdownString(text)));

		rendered.element.classList.add('ap-app-markdown');
		container.appendChild(rendered.element);

		return rendered.element;
	}

	button(container: HTMLElement, selector: string, focusId: string, label: string, run: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button${selector}`));

		button.type = 'button';
		button.textContent = label;
		button.dataset.focus = focusId;
		this.focusTargets.set(focusId, button);
		this.store.add(addDisposableListener(button, EventType.CLICK, () => run()));

		return button;
	}

	field<T extends HTMLInputElement | HTMLTextAreaElement>(element: T, focusId: string, onInput: (value: string) => void): T {
		element.dataset.focus = focusId;
		this.focusTargets.set(focusId, element);
		this.store.add(addDisposableListener(element, EventType.INPUT, () => onInput(element.value)));

		return element;
	}

	listen(element: HTMLElement, type: string, handler: (e: Event) => void): void {
		this.store.add(addDisposableListener(element, type, handler));
	}

	block(button: HTMLButtonElement, reason: string | undefined): void {
		button.disabled = !!reason;
		button.classList.toggle('blocked', !!reason);
		button.title = reason ?? '';
	}
}

export function badge(container: HTMLElement, tone: Tone, text: string): HTMLElement {
	const element = append(container, $(`span.ap-app-badge.${tone}`));

	element.textContent = text;

	return element;
}

export function sectionLabel(container: HTMLElement, text: string): HTMLElement {
	const element = append(container, $('.ap-app-label'));

	element.textContent = text;

	return element;
}

export function when(value: string | null | undefined): string {
	if (!value) {
		return '—';
	}

	const time = Date.parse(value);

	return isNaN(time) ? value : fromNow(time, true);
}

export function stamp(value: string | null | undefined): string {
	if (!value) {
		return '—';
	}

	const date = new Date(value);

	return isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function scopeReason(access: IScopeAccess, write: boolean): string | undefined {
	if (write && !access.write) {
		return localize('actionPlatform.app.needsWrite', "Needs write scope");
	}

	return undefined;
}

export function renderLoadState<T>(container: HTMLElement, loadable: ILoadable<T>, ui: AppUi, focusId: string, retry: () => void): loadable is ILoadable<T> & { data: T } {
	if (loadable.data !== undefined) {
		return true;
	}

	const box = append(container, $('.ap-app-state'));

	if (loadable.error) {
		box.setAttribute('role', 'alert');
		append(box, $('.ap-app-state-text')).textContent = loadable.error;
		ui.button(box, '.ap-app-btn', focusId, localize('actionPlatform.app.retry', "Retry"), retry);
	} else {
		box.setAttribute('role', 'status');
		box.textContent = localize('actionPlatform.app.loading', "Loading…");
	}

	return false;
}

export abstract class AppTab extends Disposable {

	private readonly source = new CancellationTokenSource();

	constructor(protected readonly host: IAppPageHost) {
		super();
		this._register(toDisposable(() => this.source.dispose(true)));
	}

	abstract readonly id: string;
	abstract label(): string;
	abstract render(container: HTMLElement, ui: AppUi): void;
	abstract refresh(): Promise<IPollResult>;

	protected get cancelled(): boolean {
		return this.source.token.isCancellationRequested;
	}

	protected async load<T>(fetch: () => Promise<T>, previous: ILoadable<T>, set: (next: ILoadable<T>) => void): Promise<IPollResult> {
		if (previous.data === undefined) {
			set({ ...previous, loading: true, error: undefined });
			this.host.render();
		}

		try {
			const data = await fetch();

			if (this.cancelled) {
				return { running: false, changed: false, failed: false };
			}

			const changed = JSON.stringify(data) !== JSON.stringify(previous.data);

			set({ data, loading: false });

			if (changed) {
				this.host.render();
			}

			return { running: false, changed, failed: false };
		} catch (err) {
			if (this.cancelled || isCancellationError(err)) {
				return { running: false, changed: false, failed: false };
			}

			set({ data: previous.data, loading: false, error: toErrorMessage(err) });
			this.host.render();

			return { running: false, changed: false, failed: true };
		}
	}

	protected async act(run: () => Promise<void>): Promise<void> {
		try {
			await run();
		} catch (err) {
			if (!this.cancelled) {
				this.host.toast(toErrorMessage(err));
			}
		}
	}
}
