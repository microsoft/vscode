/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isDefined } from '../../../../../base/common/types.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { SessionsCategories } from '../../common/categories.js';
import { SessionDoneReason } from '../../common/sessionAutoDone.js';
import { ISessionAutoDoneEntry, ISessionAutoDoneReceipt, ISessionAutoDoneService } from '../sessionAutoDoneService.js';
import { SESSIONS_PROTOTYPE_AUTO_DONE_SETTING, SESSIONS_PROTOTYPE_QUIET_LIST_NEEDS_YOU_SETTING, SESSIONS_PROTOTYPE_QUIET_LIST_SETTING, SESSIONS_PROTOTYPE_TAGS_SETTING, SESSIONS_PROTOTYPE_TAGS_SWITCHER_SETTING, SessionsPrototypeAutoDoneEnabled } from '../sessionsPrototypes.js';
import { ISessionsListNoticeHost, registerSessionsListNotice } from './sessionsListNotice.js';

const $ = DOM.$;

const REVIEW_AUTO_DONE_COMMAND_ID = 'sessions.prototype.autoDone.review';

const REASON_ORDER: readonly SessionDoneReason[] = [SessionDoneReason.PullRequestMerged, SessionDoneReason.PullRequestClosed, SessionDoneReason.AnswerRead, SessionDoneReason.QuickChatRead, SessionDoneReason.Idle];

function formatReasonCount(reason: SessionDoneReason, count: number): string {
	switch (reason) {
		case SessionDoneReason.PullRequestMerged:
			return count === 1 ? localize('autoDone.count.prMerged1', "1 merged pull request") : localize('autoDone.count.prMerged', "{0} merged pull requests", count);
		case SessionDoneReason.PullRequestClosed:
			return count === 1 ? localize('autoDone.count.prClosed1', "1 closed pull request") : localize('autoDone.count.prClosed', "{0} closed pull requests", count);
		case SessionDoneReason.AnswerRead:
			return count === 1 ? localize('autoDone.count.answerRead1', "1 read answer") : localize('autoDone.count.answerRead', "{0} read answers", count);
		case SessionDoneReason.QuickChatRead:
			return count === 1 ? localize('autoDone.count.quickChat1', "1 read chat") : localize('autoDone.count.quickChat', "{0} read chats", count);
		case SessionDoneReason.Idle:
			return count === 1 ? localize('autoDone.count.idle1', "1 idle session") : localize('autoDone.count.idle', "{0} idle sessions", count);
	}
}

function getReasonGroupLabel(reason: SessionDoneReason): string {
	switch (reason) {
		case SessionDoneReason.PullRequestMerged: return localize('autoDone.group.prMerged', "Pull request merged");
		case SessionDoneReason.PullRequestClosed: return localize('autoDone.group.prClosed', "Pull request closed");
		case SessionDoneReason.AnswerRead: return localize('autoDone.group.answerRead', "Answer read, as its agent declared");
		case SessionDoneReason.QuickChatRead: return localize('autoDone.group.quickChat', "Quick chat read a day ago");
		case SessionDoneReason.Idle: return localize('autoDone.group.idle', "Read days ago, without changes");
	}
}

function formatReceipt(receipt: ISessionAutoDoneReceipt): string {
	const parts = REASON_ORDER
		.map(reason => ({ reason, count: receipt.entries.filter(entry => entry.reason === reason).length }))
		.filter(part => part.count > 0)
		.map(part => formatReasonCount(part.reason, part.count));
	return receipt.entries.length === 1
		? localize('autoDone.receipt1', "Moved 1 finished session to Done: {0}.", parts.join(', '))
		: localize('autoDone.receipt', "Moved {0} finished sessions to Done: {1}.", receipt.entries.length, parts.join(', '));
}

/** Appends a link-like button that runs `run` on click, Enter or Space. */
function appendReceiptAction(container: HTMLElement, store: DisposableStore, content: string | ThemeIcon, label: string, run: () => void): HTMLElement {
	const action = DOM.append(container, $('a.session-auto-done-receipt-action', { role: 'button', tabindex: '0', 'aria-label': label }));
	if (typeof content === 'string') {
		action.textContent = content;
	} else {
		action.classList.add('session-auto-done-receipt-dismiss');
		DOM.append(action, renderIcon(content));
	}
	store.add(DOM.addDisposableListener(action, DOM.EventType.CLICK, e => { DOM.EventHelper.stop(e, true); run(); }));
	store.add(DOM.addDisposableListener(action, DOM.EventType.KEY_DOWN, e => {
		const event = new StandardKeyboardEvent(e);
		if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
			DOM.EventHelper.stop(e, true);
			run();
		}
	}));
	return action;
}

/** The one-line receipt of Auto Done above the sessions: how many moved to Done, with Review and Undo. */
class SessionAutoDoneNotice extends Disposable {
	constructor(
		host: ISessionsListNoticeHost,
		@ISessionAutoDoneService autoDoneService: ISessionAutoDoneService,
		@ICommandService commandService: ICommandService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		// The setting gates the service, which then exists only where the prototype can run.
		const enabled = observableConfigValue(SESSIONS_PROTOTYPE_AUTO_DONE_SETTING, false, configurationService);
		const notice = this._register(new MutableDisposable<DisposableStore>());
		this._register(autorun(reader => {
			const receipt = enabled.read(reader) ? autoDoneService.receipt.read(reader) : undefined;
			const hadNotice = !!notice.value;
			notice.clear();
			if (!receipt) {
				if (hadNotice) {
					host.relayout();
				}
				return;
			}
			const store = new DisposableStore();
			const description = formatReceipt(receipt);
			const element = $('.session-auto-done-receipt', { role: 'region', 'aria-label': description });
			DOM.append(element, renderIcon(Codicon.check)).classList.add('session-auto-done-receipt-icon');
			const text = DOM.append(element, $('span.session-auto-done-receipt-text', undefined, receipt.entries.length === 1
				? localize('autoDone.short1', "1 moved to Done")
				: localize('autoDone.short', "{0} moved to Done", receipt.entries.length)));
			store.add(hoverService.setupDelayedHover(text, { content: description }));
			appendReceiptAction(element, store, localize('autoDone.review', "Review"), localize('autoDone.reviewLabel', "Review the sessions moved to Done"), () => { void commandService.executeCommand(REVIEW_AUTO_DONE_COMMAND_ID); });
			appendReceiptAction(element, store, localize('autoDone.undo', "Undo"), localize('autoDone.undoLabel', "Bring the sessions back from Done"), () => { void autoDoneService.restore(receipt.entries.map(entry => entry.sessionId)); host.focusSessionsList(); });
			appendReceiptAction(element, store, Codicon.close, localize('autoDone.dismiss', "Dismiss"), () => { autoDoneService.dismissReceipt(); host.focusSessionsList(); });
			store.add(DOM.addDisposableListener(element, DOM.EventType.KEY_DOWN, e => {
				if (new StandardKeyboardEvent(e).equals(KeyCode.Escape)) {
					DOM.EventHelper.stop(e, true);
					autoDoneService.dismissReceipt();
					host.focusSessionsList();
				}
			}));
			host.container.appendChild(element);
			store.add(toDisposable(() => element.remove()));
			notice.value = store;
			host.relayout();
			if (!hadNotice) {
				host.announce(description);
			}
		}));
	}
}

registerSessionsListNotice((instantiation, host) => instantiation.createInstance(SessionAutoDoneNotice, host), 'top');

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.autoDone.run',
			title: localize2('autoDone.run', "Move Finished Sessions to Done"),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionsPrototypeAutoDoneEnabled,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const autoDoneService = accessor.get(ISessionAutoDoneService);
		const notificationService = accessor.get(INotificationService);
		const moved = await autoDoneService.run('command');
		if (!moved) {
			notificationService.info(localize('autoDone.nothing', "No finished sessions to move to Done."));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: REVIEW_AUTO_DONE_COMMAND_ID,
			title: localize2('autoDone.reviewCommand', "Review Sessions Moved to Done..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionsPrototypeAutoDoneEnabled,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const autoDoneService = accessor.get(ISessionAutoDoneService);
		const quickInputService = accessor.get(IQuickInputService);
		const notificationService = accessor.get(INotificationService);
		const entries = autoDoneService.getMovedEntries();
		if (!entries.length) {
			notificationService.info(localize('autoDone.nothingMoved', "No session this window moved to Done is still there."));
			return;
		}
		type EntryItem = IQuickPickItem & { readonly entry: ISessionAutoDoneEntry };
		const items: (EntryItem | IQuickPickSeparator)[] = [];
		for (const reason of REASON_ORDER) {
			const ofReason = entries.filter(entry => entry.reason === reason);
			if (!ofReason.length) {
				continue;
			}
			items.push({ type: 'separator', label: getReasonGroupLabel(reason) });
			for (const entry of ofReason) {
				const was = [
					entry.wasPinned ? localize('autoDone.wasPinned', "was pinned") : undefined,
					entry.priority !== undefined && entry.priority <= 1 ? localize('autoDone.wasPriority', "was P{0}", entry.priority) : undefined,
				].filter(isDefined);
				items.push({ entry, label: entry.title, description: was.length ? was.join(', ') : undefined });
			}
		}
		const picked = await quickInputService.pick(items, {
			canPickMany: true,
			title: localize('autoDone.reviewTitle', "Sessions Moved to Done"),
			placeHolder: localize('autoDone.reviewPlaceholder', "Select the sessions to bring back; they stay until they change"),
		});
		if (picked?.length) {
			await autoDoneService.restore(picked.map(item => item.entry.sessionId));
		}
	}
});

interface IPrototypeItem extends IQuickPickItem {
	readonly setting: string;
	readonly on: boolean | string;
	readonly off: boolean | string;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.choose',
			title: localize2('choosePrototypes', "Choose Sessions List Prototypes..."),
			category: SessionsCategories.Sessions,
			f1: true,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const quickInputService = accessor.get(IQuickInputService);
		const items: IPrototypeItem[] = [
			{ setting: SESSIONS_PROTOTYPE_TAGS_SETTING, on: true, off: false, label: localize('prototype.tags', "Tags and Views"), detail: localize('prototype.tags.detail', "Tag sessions and give them a priority, then switch between saved views from the Sessions header.") },
			{ setting: SESSIONS_PROTOTYPE_TAGS_SWITCHER_SETTING, on: 'tabs', off: 'header', label: localize('prototype.tabs', "Tags and Views: Views as Tabs"), detail: localize('prototype.tabs.detail', "Show saved views as tabs above the list instead of in the Sessions header.") },
			{ setting: SESSIONS_PROTOTYPE_QUIET_LIST_SETTING, on: true, off: false, label: localize('prototype.quiet', "Quiet List"), detail: localize('prototype.quiet.detail', "Fold quiet sessions at the end of each section instead of hiding older ones.") },
			{ setting: SESSIONS_PROTOTYPE_QUIET_LIST_NEEDS_YOU_SETTING, on: true, off: false, label: localize('prototype.needsYou', "Quiet List: Needs You Section"), detail: localize('prototype.needsYou.detail', "List the sessions that need you above everything else, with the reason.") },
			{ setting: SESSIONS_PROTOTYPE_AUTO_DONE_SETTING, on: true, off: false, label: localize('prototype.autoDone', "Auto Done"), detail: localize('prototype.autoDone.detail', "Move finished sessions to Done on their own, with a receipt to review and undo.") },
		];
		const picked = await quickInputService.pick(items.map(item => ({ ...item, picked: configurationService.getValue(item.setting) === item.on })), {
			canPickMany: true,
			title: localize('choosePrototypes.title', "Sessions List Prototypes"),
			placeHolder: localize('choosePrototypes.placeholder', "Select the prototypes to try"),
		});
		if (!picked) {
			return;
		}
		for (const item of items) {
			const value = picked.some(candidate => candidate.setting === item.setting) ? item.on : item.off;
			if (configurationService.getValue(item.setting) !== value) {
				await configurationService.updateValue(item.setting, value, ConfigurationTarget.USER);
			}
		}
	}
});
