/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import { buildBriefing, estimateTokens, matchesNote, parseTags } from '../common/actionPlatformApp.js';
import { IActionPlatformContextEntry } from '../common/actionPlatformContextEntries.js';
import { AppTab, AppUi, ILoadable, IPollResult, renderLoadState, when } from './actionPlatformAppParts.js';

interface IContextList {
	readonly items: readonly IActionPlatformContextEntry[];
	readonly can_write?: boolean;
	readonly can_delete?: boolean;
}

interface INoteForm {
	readonly id: string | undefined;
	title: string;
	tags: string;
	body: string;
}

export class AppContextTab extends AppTab {

	readonly id = 'context';

	private list: ILoadable<IContextList> = { loading: false };
	private selected: string | undefined;
	private query = '';
	private form: INoteForm | undefined;
	private deleting = false;
	private busy = false;
	private copied = false;
	private preview = false;

	label(): string {
		return localize('actionPlatform.app.tabContext', "Context");
	}

	private get entries(): readonly IActionPlatformContextEntry[] {
		return this.list.data?.items ?? [];
	}

	private get current(): IActionPlatformContextEntry | undefined {
		return this.entries.find(entry => entry.id === this.selected);
	}

	private writeReason(): string | undefined {
		if (!this.host.access().write || this.list.data?.can_write === false) {
			return localize('actionPlatform.app.needsWrite', "Needs write scope");
		}

		return this.busy ? localize('actionPlatform.app.working', "Working…") : undefined;
	}

	private deleteReason(): string | undefined {
		const write = this.writeReason();

		if (write) {
			return write;
		}

		return this.list.data?.can_delete === false ? localize('actionPlatform.app.needsMaintainer', "Deleting notes needs the maintainer role") : undefined;
	}

	private briefing(): string {
		const app = this.host.app;

		return buildBriefing(`${app.organization.name} / ${app.project.name} / ${app.app.name}`, this.entries);
	}

	async refresh(): Promise<IPollResult> {
		const result = await this.load(() => this.host.request<IContextList>('context'), this.list, next => this.list = next);

		if (!this.current && !this.form && this.entries.length) {
			this.selected = this.entries[0].id;
			this.host.render();
		}

		return result;
	}

	render(container: HTMLElement, ui: AppUi): void {
		const top = append(container, $('.ap-app-card.ap-app-pad.ap-app-stack'));

		if (!renderLoadState(top, this.list, ui, 'context:retry', () => this.refresh())) {
			return;
		}

		const briefing = this.briefing();
		const bar = append(top, $('.ap-app-row'));
		const copy = ui.button(bar, `.ap-app-btn.primary${this.copied ? '.copied' : ''}`, 'context:copy', this.copied ? localize('actionPlatform.app.copied', "Copied") : localize('actionPlatform.app.copyBriefing', "Copy context as agent briefing"), () => this.copyBriefing(briefing));

		copy.setAttribute('aria-live', 'polite');
		ui.button(bar, '.ap-app-btn', 'context:open', localize('actionPlatform.app.openInEditor', "Open in editor"), () => this.act(() => this.host.openDocument(`${this.host.app.app.name}/context-briefing.md`, briefing, 'markdown')));
		append(bar, $('span.ap-app-muted.ap-app-small.ap-app-mono')).textContent = localize('actionPlatform.app.briefingSize', "~{0} tokens (estimate) · {1} notes", estimateTokens(briefing), this.entries.length);

		if (this.list.error) {
			append(top, $('.ap-app-bad.ap-app-small')).textContent = this.list.error;
		}

		if (this.preview) {
			const box = append(top, $('div'));

			append(box, $('.ap-app-label')).textContent = localize('actionPlatform.app.briefingPreview', "Briefing preview (read-only markdown)");

			const pre = append(box, $('pre.ap-app-preview.ap-app-mono'));

			pre.tabIndex = 0;
			pre.setAttribute('aria-label', localize('actionPlatform.app.briefingPreviewLabel', "Agent briefing preview"));
			pre.textContent = briefing;
		}

		const split = append(container, $('.ap-app-split'));

		this.renderList(split, ui);

		const reader = append(split, $('.ap-app-card.wide.ap-app-pad.ap-app-stack'));

		if (this.form) {
			this.renderForm(reader, this.form, ui);
		} else if (this.current) {
			this.renderReader(reader, this.current, ui);
		} else {
			append(reader, $('.ap-app-muted.ap-app-small')).textContent = localize('actionPlatform.app.selectNote', "Select a note to read it, or create a new one.");
		}
	}

	private renderList(container: HTMLElement, ui: AppUi): void {
		const card = append(container, $('.ap-app-card'));
		const head = append(card, $('.ap-app-card-head'));
		const label = append(head, $<HTMLLabelElement>('label.ap-app-label.ap-app-inline'));

		label.htmlFor = 'ap-app-note-search';
		label.textContent = localize('actionPlatform.app.searchNotes', "Search notes");

		const create = ui.button(head, '.ap-app-btn.ap-app-btn-small.ap-app-end', 'context:new', localize('actionPlatform.app.newNote', "New note"), () => {
			this.form = { id: undefined, title: '', tags: '', body: '' };
			this.deleting = false;
			this.host.render();
			this.host.focus('form:title');
		});

		ui.block(create, this.writeReason());

		const input = ui.field(append(head, $<HTMLInputElement>('input.ap-app-input')), 'context:search', value => {
			this.query = value;
			this.host.render();
		});

		input.id = 'ap-app-note-search';
		input.value = this.query;
		input.placeholder = localize('actionPlatform.app.searchPlaceholder', "Title, tag or text");

		const visible = this.entries.filter(entry => matchesNote(entry, this.query));

		for (const entry of visible) {
			const selected = entry.id === this.selected && !this.form;
			const item = ui.button(card, `.ap-app-item${selected ? '.selected' : ''}`, `note:${entry.id}`, '', () => {
				this.selected = entry.id;
				this.form = undefined;
				this.deleting = false;
				this.host.render();
			});

			item.setAttribute('aria-pressed', String(selected));
			append(item, $('span.ap-app-item-title')).textContent = entry.title;

			if (entry.tags.length) {
				append(item, $('span.ap-app-item-tags')).textContent = entry.tags.join(', ');
			}

			append(item, $('span.ap-app-item-meta')).textContent = localize('actionPlatform.app.updated', "Updated {0}", when(entry.updated_at));
		}

		if (!visible.length) {
			append(card, $('.ap-app-state')).textContent = this.entries.length
				? localize('actionPlatform.app.noMatch', "No notes match this search.")
				: localize('actionPlatform.app.noNotes', "No context notes yet.");
		}
	}

	private renderReader(container: HTMLElement, entry: IActionPlatformContextEntry, ui: AppUi): void {
		const head = append(container, $('.ap-app-row'));
		const title = append(head, $('.ap-app-grow'));

		append(title, $('.ap-app-heading')).textContent = entry.title;

		if (entry.tags.length) {
			append(title, $('.ap-app-item-tags')).textContent = entry.tags.join(', ');
		}

		append(title, $('.ap-app-item-meta')).textContent = localize('actionPlatform.app.updated', "Updated {0}", when(entry.updated_at));

		const edit = ui.button(head, '.ap-app-btn', 'note:edit', localize('actionPlatform.app.edit', "Edit"), () => {
			this.form = { id: entry.id, title: entry.title, tags: entry.tags.join(', '), body: entry.body };
			this.deleting = false;
			this.host.render();
			this.host.focus('form:title');
		});

		ui.block(edit, this.writeReason());

		const remove = ui.button(head, '.ap-app-btn.danger', 'note:delete', localize('actionPlatform.app.delete', "Delete"), () => {
			this.deleting = true;
			this.host.render();
			this.host.focus('delete:no');
		});

		ui.block(remove, this.deleteReason());

		if (this.deleting) {
			const panel = append(container, $('.ap-app-confirm'));

			panel.setAttribute('role', 'alertdialog');
			panel.setAttribute('aria-label', localize('actionPlatform.app.confirmDelete', "Confirm note deletion"));
			append(panel, $('.ap-app-confirm-title')).textContent = localize('actionPlatform.app.deleteTitle', "Delete this note?");
			append(panel, $('.ap-app-muted.ap-app-small')).textContent = localize('actionPlatform.app.deleteText', "The note leaves the context shared with agents. This cannot be undone.");

			const buttons = append(panel, $('.ap-app-row'));
			const go = ui.button(buttons, '.ap-app-btn.primary', 'delete:go', localize('actionPlatform.app.confirm', "Confirm"), () => this.remove(entry));

			ui.block(go, this.deleteReason());
			ui.button(buttons, '.ap-app-btn', 'delete:no', localize('actionPlatform.app.cancel', "Cancel"), () => {
				this.deleting = false;
				this.host.render();
			});
		}

		ui.markdown(append(container, $('.ap-app-text')), entry.body);
	}

	private renderForm(container: HTMLElement, form: INoteForm, ui: AppUi): void {
		append(container, $('.ap-app-heading')).textContent = form.id ? localize('actionPlatform.app.editNote', "Edit note") : localize('actionPlatform.app.newNoteHeading', "New note");

		const field = (id: string, label: string) => {
			const box = append(container, $('.ap-app-field'));
			const element = append(box, $<HTMLLabelElement>('label'));

			element.htmlFor = id;
			element.textContent = label;

			return box;
		};
		const titleInput = ui.field(append(field('ap-app-note-title', localize('actionPlatform.app.noteTitle', "Title")), $<HTMLInputElement>('input.ap-app-input')), 'form:title', value => {
			form.title = value;
			updateSave();
		});
		const tagsInput = ui.field(append(field('ap-app-note-tags', localize('actionPlatform.app.noteTags', "Tags (comma separated)")), $<HTMLInputElement>('input.ap-app-input.ap-app-mono')), 'form:tags', value => form.tags = value);
		const bodyInput = ui.field(append(field('ap-app-note-body', localize('actionPlatform.app.noteBody', "Body")), $<HTMLTextAreaElement>('textarea.ap-app-input')), 'form:body', value => form.body = value);

		titleInput.id = 'ap-app-note-title';
		titleInput.value = form.title;
		titleInput.required = true;
		tagsInput.id = 'ap-app-note-tags';
		tagsInput.value = form.tags;
		bodyInput.id = 'ap-app-note-body';
		bodyInput.rows = 8;
		bodyInput.value = form.body;

		const bar = append(container, $('.ap-app-row'));
		const save = ui.button(bar, '.ap-app-btn.primary', 'form:save', localize('actionPlatform.app.save', "Save"), () => this.save(form));

		ui.button(bar, '.ap-app-btn', 'form:cancel', localize('actionPlatform.app.cancel', "Cancel"), () => {
			this.form = undefined;
			this.host.render();
		});

		const hint = append(bar, $('span.ap-app-muted.ap-app-small'));
		const updateSave = () => {
			const empty = !form.title.trim();

			ui.block(save, this.writeReason() ?? (empty ? localize('actionPlatform.app.titleFirst', "Add a title first") : undefined));
			hint.textContent = empty ? localize('actionPlatform.app.titleRequired', "A title is required.") : '';
		};

		updateSave();
	}

	private async save(form: INoteForm): Promise<void> {
		const title = form.title.trim();

		if (!title || this.writeReason()) {
			return;
		}

		this.busy = true;
		this.host.render();

		await this.act(async () => {
			const body = { title, body: form.body, tags: parseTags(form.tags) };
			const saved = form.id
				? await this.host.request<IActionPlatformContextEntry>(`context/${encodeURIComponent(form.id)}`, { method: 'PATCH', body })
				: await this.host.request<IActionPlatformContextEntry>('context', { method: 'POST', body });

			this.selected = saved.id;
			this.form = undefined;
			this.host.toast(form.id
				? localize('actionPlatform.app.noteSaved', "Saved note \"{0}\".", title)
				: localize('actionPlatform.app.noteCreated', "Created note \"{0}\".", title));
		});

		this.busy = false;
		await this.refresh();
		this.host.render();
	}

	private async remove(entry: IActionPlatformContextEntry): Promise<void> {
		if (this.deleteReason()) {
			return;
		}

		this.busy = true;
		this.host.render();

		await this.act(async () => {
			await this.host.request(`context/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
			this.selected = undefined;
			this.deleting = false;
			this.host.toast(localize('actionPlatform.app.noteDeleted', "Deleted note \"{0}\".", entry.title));
		});

		this.busy = false;
		await this.refresh();
		this.host.render();
	}

	private async copyBriefing(briefing: string): Promise<void> {
		await this.act(async () => {
			await this.host.copy(briefing);
			this.copied = true;
			this.preview = true;
			this.host.render();
			disposableTimeout(() => {
				this.copied = false;
				this.host.render();
			}, 1800, this._store);
		});
	}
}
