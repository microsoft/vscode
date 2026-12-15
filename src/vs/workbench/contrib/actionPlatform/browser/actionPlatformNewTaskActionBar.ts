/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';

export interface INewTaskActionHooks {
	cancel(): void;
	saveDraft(): void;
	send(): void;
}

export interface INewTaskActionState {
	readonly busy: 'draft' | 'send' | undefined;
	readonly canSend: boolean;
	readonly sendBlockedReason?: string;
}

export type NewTaskMessageKind = 'error' | 'ok';

/**
 * Fixed footer of the New Task page: Cancel, Save Draft and Approve and Send, with the status message between them.
 */
export class NewTaskActionBar extends Disposable {

	readonly element: HTMLElement;

	private readonly cancelButton: HTMLButtonElement;
	private readonly draftButton: HTMLButtonElement;
	private readonly sendButton: HTMLButtonElement;
	private readonly sendIcon: HTMLElement;
	private readonly message: HTMLElement;

	constructor(parent: HTMLElement, hooks: INewTaskActionHooks) {
		super();

		this.element = append(parent, $('.ap-nt-bar'));

		const left = append(this.element, $('.ap-nt-bar-group'));

		this.message = append(this.element, $('.ap-nt-bar-message'));
		this.message.setAttribute('role', 'status');
		this.message.setAttribute('aria-live', 'polite');

		const right = append(this.element, $('.ap-nt-bar-group'));

		this.cancelButton = this.button(left, '.ap-nt-btn', localize('actionPlatform.newTask.cancel', "Cancel"), hooks.cancel);
		this.draftButton = this.button(left, '.ap-nt-btn', localize('actionPlatform.newTask.saveDraft', "Save Draft"), hooks.saveDraft);
		append(this.draftButton, $('kbd.ap-nt-kbd')).textContent = isMacintosh ? '⌘ Enter' : 'Ctrl+Enter';
		this.sendButton = this.button(right, '.ap-nt-btn.primary', localize('actionPlatform.newTask.send', "Approve and Send"), hooks.send);
		this.sendIcon = append(this.sendButton, $(`span${ThemeIcon.asCSSSelector(Codicon.arrowRight)}`));
	}

	private button(container: HTMLElement, selector: string, label: string, run: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button${selector}`));

		button.type = 'button';
		append(button, $('span.ap-nt-btn-label')).textContent = label;
		this._register(addDisposableListener(button, EventType.CLICK, e => {
			e.preventDefault();
			run();
		}));

		return button;
	}

	setState(state: INewTaskActionState): void {
		const busy = !!state.busy;

		this.cancelButton.disabled = busy;
		this.draftButton.disabled = busy;
		this.sendButton.disabled = busy || !state.canSend;
		this.sendButton.title = state.canSend ? '' : state.sendBlockedReason ?? '';
		this.sendButton.classList.toggle('busy', state.busy === 'send');
		this.draftButton.classList.toggle('busy', state.busy === 'draft');
		this.sendIcon.className = ThemeIcon.asClassName(state.busy === 'send' ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.arrowRight);
		this.element.setAttribute('aria-busy', String(busy));
	}

	showMessage(text: string | undefined, kind: NewTaskMessageKind = 'error'): void {
		this.message.textContent = text ?? '';
		this.message.classList.toggle('error', !!text && kind === 'error');
		this.message.classList.toggle('ok', !!text && kind === 'ok');
	}
}
