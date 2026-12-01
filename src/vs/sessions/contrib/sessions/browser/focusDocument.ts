/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { dirname, isEqual, joinPath } from '../../../../base/common/resources.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ITextFileService } from '../../../../workbench/services/textfile/common/textfiles.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';

interface IFocusLine {
	readonly id: string;
	readonly text: string;
	readonly prefix: string;
	readonly workspace?: string;
	readonly line: number;
	readonly end: number;
}

function parseLines(lines: string[]): IFocusLine[] {
	const items: IFocusLine[] = [];
	const ids = new Set<string>();
	let fence: string | undefined;
	for (const [line, value] of lines.entries()) {
		const delimiter = /^ {0,3}(?<fence>`{3,}|~{3,})(?<tail>.*)$/.exec(value)?.groups;
		if (delimiter && !fence) {
			fence = delimiter.fence;
			continue;
		}
		if (fence) {
			if (delimiter?.fence.startsWith(fence) && !delimiter.tail.trim()) {
				fence = undefined;
			}
			continue;
		}
		const match = /^(?<prefix>(?:[-*+]|\d+[.)])\s+(?:\[(?<checked>[ xX])\]\s+)?)(?<text>.+?)\s*$/.exec(value)?.groups;
		if (!match || match.checked?.toLowerCase() === 'x') {
			continue;
		}
		const marker = /\s+<!-- focus:(?<id>[\w-]+)(?: workspace:(?<workspace>\S+))? -->$/.exec(match.text);
		const text = match.text.slice(0, marker?.index).trim();
		const id = marker?.groups?.id ?? `text:${text}`;
		if (!text || text.includes('<!-- focus:') || marker && !isUUID(id) || ids.has(id)) {
			throw new Error(localize('focus.invalidLine', "Check line {0} in focus.md. Use a distinct title for a new bullet and keep existing focus IDs unique.", line + 1));
		}
		ids.add(id);
		let end = line + 1;
		// Move indented notes and nested bullets with their owning focus.
		for (let next = end; next < lines.length; next++) {
			if (lines[next].trim()) {
				if (!/^\s/.test(lines[next])) {
					break;
				}
				end = next + 1;
			}
		}
		items.push({ text, prefix: match.prefix, id, line, end, workspace: marker?.groups?.workspace && decodeURIComponent(marker.groups.workspace) });
	}
	return items;
}

function validateTitle(text: string): void {
	if (!text.trim() || /[\r\n]/.test(text) || text.includes('<!-- focus:')) {
		throw new Error(localize('focus.invalidTitle', "Enter a single-line focus without a focus ID marker."));
	}
}

export class FocusDocument extends Disposable {
	readonly resource;
	readonly items = observableValue<readonly IFocusLine[]>(this, []);
	private readonly queue = new Sequencer();
	private lastText: string | undefined;

	constructor(
		@IFileService private readonly files: IFileService,
		@ITextFileService private readonly textFiles: ITextFileService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this.resource = joinPath(profiles.currentProfile.location, 'focus.md');
		const reload = this._register(new RunOnceScheduler(() => this.refresh().catch(error => notifications.error(error)), 0));
		const watcher = this._register(files.createWatcher(dirname(this.resource), { recursive: false, excludes: [] }));
		this._register(Event.any(watcher.onDidChange, files.onDidFilesChange)(e => {
			if (e.contains(this.resource)) {
				reload.schedule();
			}
		}));
		this._register(files.onDidRunOperation(e => {
			if (isEqual(e.resource, this.resource) || isEqual(e.target?.resource, this.resource)) {
				reload.schedule();
			}
		}));
	}

	private async read() {
		try {
			return await this.files.readFile(this.resource);
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw error;
			}
			return undefined;
		}
	}

	refresh(): Promise<void> {
		return this.queue.queue(async () => {
			try {
				const file = await this.read();
				this.publish(file?.value.toString() ?? '');
			} catch (error) {
				this.lastText = undefined;
				if (!this._store.isDisposed) {
					this.items.set([], undefined);
				}
				throw error;
			}
		});
	}

	private publish(text: string): void {
		if (text !== this.lastText && !this._store.isDisposed) {
			const items = parseLines(text.split(/\r?\n/));
			this.lastText = text;
			this.items.set(items, undefined);
		}
	}

	private change<T>(edit: (lines: string[], items: IFocusLine[]) => T): Promise<T> {
		return this.queue.queue(async () => {
			const file = await this.read();
			const before = file?.value.toString() ?? '';
			const eol = before.includes('\r\n') ? '\r\n' : '\n';
			const lines = file ? before.split(eol) : [`# ${localize('focus.documentTitle', "Focus")}`, '', ''];
			const result = edit(lines, parseLines(lines));
			const after = lines.join(eol);
			if (!file || before !== after) {
				if (this.textFiles.isDirty(this.resource)) {
					throw new Error(localize('focus.dirty', "Save your changes to focus.md before changing the list here."));
				}
				parseLines(lines);
				const value = VSBuffer.fromString(after);
				if (file) {
					await this.files.writeFile(this.resource, value, { etag: file.etag, mtime: file.mtime });
				} else {
					await this.files.createFile(this.resource, value);
				}
			}
			this.publish(after);
			return result;
		});
	}

	async ensureFile(): Promise<void> {
		// An invalid document must still be openable so the user can repair it.
		if (!await this.read()) {
			await this.change(() => { });
		}
	}

	add(text: string, id: string, workspace?: string): Promise<void> {
		return this.change((lines, items) => {
			validateTitle(text);
			const end = items.at(-1)?.end;
			const start = /^# /.test(lines[0]) ? (lines[1] === '' ? 2 : 1) : 0;
			const scope = workspace ? ` workspace:${encodeURIComponent(workspace)}` : '';
			lines.splice(end ?? start, 0, `- [ ] ${text.trim()} <!-- focus:${id}${scope} -->`);
		});
	}

	move(id: string, target: string): Promise<void> {
		return this.change((lines, items) => {
			const from = items.find(item => item.id === id);
			const to = items.find(item => item.id === target);
			if (!from || !to) {
				throw new Error(localize('focus.changed', "The focus list changed. Select the focus again."));
			}
			const block = lines.splice(from.line, from.end - from.line);
			lines.splice(from.line < to.line ? to.end - block.length : to.line, 0, ...block);
		});
	}

	remove(id: string): Promise<boolean> {
		return this.change((lines, items) => {
			const item = items.find(item => item.id === id);
			if (!item) {
				return false;
			}
			lines.splice(item.line, item.end - item.line);
			return true;
		});
	}

	/** Preserve the original bullet syntax, scope marker and notes, giving a hand-written bullet a stable ID on its first edit. */
	updateItem(id: string, title?: string): Promise<string | undefined> {
		const stable = isUUID(id) ? id : generateUuid();
		return this.change((lines, items) => {
			const item = items.find(item => item.id === id);
			if (!item) {
				return undefined;
			}
			if (title !== undefined) {
				validateTitle(title);
			}
			const text = title?.trim() ?? item.text;
			const protectCheckbox = /^\[[ xX]\](?:\s|$)/.test(text) && !item.prefix.includes('[');
			const suffix = lines[item.line].slice(item.prefix.length + item.text.length);
			lines[item.line] = `${item.prefix}${protectCheckbox ? '[ ] ' : ''}${text}${id === stable ? '' : ` <!-- focus:${stable} -->`}${suffix}`;
			return stable;
		});
	}
}
