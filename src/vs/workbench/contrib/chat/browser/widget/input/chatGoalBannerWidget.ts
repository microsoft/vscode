/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { IManagedHover } from '../../../../../../base/browser/ui/hover/hover.js';
import { createInstantHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ChatInputStackSlot, setChatInputStackSlot } from './chatInputStack.js';
import './media/chatGoalBannerWidget.css';

const $ = dom.$;

/**
 * Slim banner that surfaces the current autopilot goal above the chat input.
 * Shows a target icon, a short "Goal: <text>" summary, and a dismiss button.
 *
 * The widget is purely presentational — owners drive its content with
 * {@link setLoading}, {@link setGoal}, and {@link clear}, and observe dismissals via
 * {@link onDismiss}.
 */
export class ChatGoalBannerWidget extends Disposable {

	readonly domNode: HTMLElement;

	private readonly _bannerEl: HTMLElement;
	private readonly _textEl: HTMLElement;
	private readonly _goalHover: IManagedHover;
	private readonly _dismissHover: IManagedHover;
	private readonly _onDismissEmitter = this._register(new Emitter<void>());
	readonly onDismiss = this._onDismissEmitter.event;
	private _slot: HTMLElement | undefined;
	private _visible = false;

	/** Add the banner to its slot in the chat input stack. */
	attachTo(slot: HTMLElement): void {
		this._slot = slot;
		slot.appendChild(this.domNode);
		setChatInputStackSlot(slot, this._visible ? ChatInputStackSlot.Docked : ChatInputStackSlot.Empty);
	}

	constructor(
		private readonly _focusInput: () => void,
		@IHoverService hoverService: IHoverService,
	) {
		super();

		this.domNode = $('.chat-goal-banner-widget');

		this._bannerEl = dom.append(this.domNode, $('.chat-goal-banner'));

		const iconEl = dom.append(this._bannerEl, $('.chat-goal-banner-icon'));
		iconEl.appendChild($(ThemeIcon.asCSSSelector(Codicon.target)));

		const labelEl = dom.append(this._bannerEl, $('.chat-goal-banner-label'));
		labelEl.textContent = localize('chat.goalBanner.label', "Goal");

		this._textEl = dom.append(this._bannerEl, $('.chat-goal-banner-text'));
		const hoverDelegate = this._register(createInstantHoverDelegate());
		this._goalHover = this._register(hoverService.setupManagedHover(hoverDelegate, this._textEl, undefined));

		const dismissBtn = dom.append(this._bannerEl, $('button.chat-goal-banner-dismiss'));
		const dismissLabel = localize('chat.goalBanner.dismiss', "Dismiss");
		dismissBtn.setAttribute('aria-label', dismissLabel);
		this._dismissHover = this._register(hoverService.setupManagedHover(hoverDelegate, dismissBtn, dismissLabel));
		dismissBtn.appendChild($(ThemeIcon.asCSSSelector(Codicon.closeSmall)));
		this._register(dom.addDisposableListener(dismissBtn, dom.EventType.CLICK, () => {
			this.clear();
			this._onDismissEmitter.fire();
		}));

		this.clear();
	}

	setLoading(): void {
		this._resetGoalHover(this._textEl);
		this._textEl.textContent = localize('chat.goalBanner.loading', "Determining goal…");
		this._textEl.classList.add('loading');
		this._show();
	}

	setGoal(summary: string): void {
		const trimmed = summary.trim();
		if (!trimmed) {
			this.clear();
			return;
		}
		// A hover prepared over the loading placeholder can outlive the pointer.
		if (this._textEl.classList.contains('loading') && !this._textEl.matches(':hover')) {
			this._goalHover.hide();
		}
		this._textEl.textContent = trimmed;
		this._textEl.classList.remove('loading');
		this._textEl.tabIndex = 0;
		this._goalHover.update(trimmed);
		this._show();
	}

	clear(): void {
		this._dismissHover.hide();
		this._resetGoalHover(this.domNode);
		this._textEl.textContent = '';
		this._textEl.classList.remove('loading');
		this._setVisible(false);
	}

	private _resetGoalHover(focusScope: HTMLElement): void {
		// Hiding a focused hover returns focus to its target.
		this._goalHover.hide();
		if (dom.isAncestorOfActiveElement(focusScope)) {
			this._focusInput();
		}
		this._textEl.removeAttribute('tabindex');
		this._goalHover.update(undefined);
	}

	private _show(): void {
		this._setVisible(true);
	}

	private _setVisible(visible: boolean): void {
		this._visible = visible;
		this.domNode.style.display = visible ? '' : 'none';
		setChatInputStackSlot(this._slot, visible ? ChatInputStackSlot.Docked : ChatInputStackSlot.Empty);
	}
}
