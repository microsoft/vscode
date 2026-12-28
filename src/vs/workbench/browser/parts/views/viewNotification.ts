/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/viewNotification.css';
import { $, addDisposableListener, append, clearNode, EventType, getWindow } from '../../../../base/browser/dom.js';
import { renderAsPlaintext, renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../base/browser/ui/hover/hover.js';
import { SeverityIcon } from '../../../../base/browser/ui/severityIcon/severityIcon.js';
import { IMarkdownString, isMarkdownString } from '../../../../base/common/htmlContent.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import Severity from '../../../../base/common/severity.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

interface IViewNotificationAction {
	readonly label: string;
	readonly ariaLabel?: string;
	run(): void | Promise<void>;
}

interface IViewNotificationOptions {
	readonly message: string | IMarkdownString;
	readonly severity: Severity;
	readonly action?: IViewNotificationAction;
	readonly secondaryAction?: IViewNotificationAction;
	readonly dismiss?: { readonly label?: string; run(): void | Promise<void> };
}

export type ViewNotificationActionKind = 'primary' | 'secondary' | 'dismiss';

export class ViewNotification extends Disposable {
	private readonly actionElements: Partial<Record<ViewNotificationActionKind, HTMLElement>> = {};

	constructor(
		private readonly container: HTMLElement,
		options: IViewNotificationOptions,
		@IOpenerService openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHoverService hoverService: IHoverService,
	) {
		super();

		container.classList.add('view-notification');
		container.setAttribute('aria-label', isMarkdownString(options.message) ? renderAsPlaintext(options.message) : options.message);
		const messageContainer = append(container, $('.message-container'));
		const icon = append(messageContainer, $('span', { 'aria-hidden': 'true' }));
		icon.className = SeverityIcon.className(options.severity);
		const messageText = append(messageContainer, $('span.message-text'));
		const messageElement = append(messageText, $('span.message'));
		if (isMarkdownString(options.message)) {
			const isTrusted = options.message.isTrusted;
			const allowCommands = typeof isTrusted === 'object' ? isTrusted.enabledCommands : !!isTrusted;
			this._register(renderMarkdown(options.message, {
				actionHandler: link => { void openerService.open(link, { allowCommands }).catch(error => this.notificationService.error(error)); },
			}, messageElement));
		} else {
			messageElement.textContent = options.message;
		}

		const actionsContainer = options.action || options.secondaryAction ? append(container, $('.notification-actions')) : undefined;
		if (options.action && actionsContainer) {
			const action = options.action;
			const button = this._register(new Button(actionsContainer, { ...defaultButtonStyles, ariaLabel: action.ariaLabel ?? action.label }));
			button.element.classList.add('message-action-button');
			this.actionElements.primary = button.element;
			button.label = action.label;
			this._register(addDisposableListener(button.element, EventType.MOUSE_DOWN, event => event.stopPropagation()));
			this._register(button.onDidClick(event => {
				event.stopPropagation();
				void this.runAction(action);
			}));
		}
		if (options.secondaryAction && actionsContainer) {
			const action = options.secondaryAction;
			const element = append(actionsContainer, $('span.message-text-action', {
				tabindex: '0',
				role: 'button',
				'aria-label': action.ariaLabel ?? action.label,
			}, action.label));
			this.actionElements.secondary = element;
			this.registerAction(element, action);
		}
		if (options.dismiss) {
			const action = options.dismiss;
			const label = action.label ?? localize('dismissViewNotification', "Dismiss");
			const element = append(container, $('span.dismiss-action.codicon.codicon-close', {
				tabindex: '0',
				role: 'button',
				'aria-label': label,
			}));
			this.actionElements.dismiss = element;
			this._register(hoverService.setupDelayedHover(element, { content: label, style: HoverStyle.Pointer }));
			this.registerAction(element, action);
		}
	}

	getFocusedAction(): ViewNotificationActionKind | undefined {
		const activeElement = getWindow(this.container).document.activeElement;
		for (const kind of ['primary', 'secondary', 'dismiss'] as const) {
			if (this.actionElements[kind] === activeElement) {
				return kind;
			}
		}
		return undefined;
	}

	focusAction(kind: ViewNotificationActionKind): void {
		this.actionElements[kind]?.focus();
	}

	private registerAction(element: HTMLElement, action: { run(): void | Promise<void> }): void {
		this._register(addDisposableListener(element, EventType.MOUSE_DOWN, event => event.stopPropagation()));
		this._register(addDisposableListener(element, EventType.CLICK, event => {
			event.stopPropagation();
			void this.runAction(action);
		}));
		this._register(addDisposableListener(element, EventType.KEY_DOWN, (event: KeyboardEvent) => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.keyCode === KeyCode.Enter || keyboardEvent.keyCode === KeyCode.Space) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				void this.runAction(action);
			}
		}));
	}

	private async runAction(action: { run(): void | Promise<void> }): Promise<void> {
		try {
			await action.run();
		} catch (error) {
			this.notificationService.error(error);
		}
	}

	override dispose(): void {
		super.dispose();
		clearNode(this.container);
		this.container.classList.remove('view-notification');
		this.container.removeAttribute('aria-label');
	}
}
