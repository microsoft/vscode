/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { SessionsCategories } from '../../common/categories.js';
import { formatSessionPriority, parseSessionQuery } from '../../common/sessionQuery.js';
import { SessionItemHasSuggestedTagsContext, SessionsPrototypeTagsEnabled } from '../sessionsPrototypes.js';
import { ISessionTagsService, normalizeSessionTag } from '../sessionTagsService.js';
import { ALL_SESSIONS_VIEW_ID, ISessionViewsService } from '../sessionViewsService.js';
import { getSessionActionTargets } from './sessionsListActions.js';
import { getActiveSessionsView, SessionsViewFocusedContext } from './sessionsView.js';
import { SessionItemContextMenuId, SessionItemOrganizeMenuGroup } from './sessionsListCommon.js';

const SessionPrioritySubmenu = new MenuId('SessionPrioritySubmenu');

MenuRegistry.appendMenuItem(SessionItemContextMenuId, {
	submenu: SessionPrioritySubmenu,
	title: localize('sessionPriority', "Priority"),
	group: SessionItemOrganizeMenuGroup,
	order: 10,
	when: SessionsPrototypeTagsEnabled,
});

const PRIORITY_LABELS = [
	localize('priority0', "P0 · Urgent"),
	localize('priority1', "P1 · High"),
	localize('priority2', "P2 · Medium"),
	localize('priority3', "P3 · Low"),
];

for (let priority = 0; priority <= 3; priority++) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `sessions.prototype.setPriority${priority}`,
				title: { value: PRIORITY_LABELS[priority], original: `P${priority}` },
				category: SessionsCategories.Sessions,
				precondition: SessionsPrototypeTagsEnabled,
				menu: [{ id: SessionPrioritySubmenu, group: '1_priority', order: priority }],
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			const sessions = getSessionActionTargets(accessor, context);
			accessor.get(ISessionTagsService).setPriority(sessions.map(session => session.sessionId), priority);
		}
	});
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.clearPriority',
			title: localize2('noPriority', "No Priority"),
			category: SessionsCategories.Sessions,
			precondition: SessionsPrototypeTagsEnabled,
			menu: [{ id: SessionPrioritySubmenu, group: '2_clear', order: 0 }],
		});
	}
	run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
		const sessions = getSessionActionTargets(accessor, context);
		accessor.get(ISessionTagsService).setPriority(sessions.map(session => session.sessionId), undefined);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.pickPriority',
			title: localize2('setPriority', "Set Priority..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionsPrototypeTagsEnabled,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.Shift | KeyCode.KeyP,
				when: ContextKeyExpr.and(SessionsPrototypeTagsEnabled, SessionsViewFocusedContext),
			},
		});
	}
	async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
		const sessions = getSessionActionTargets(accessor, context);
		const tagsService = accessor.get(ISessionTagsService);
		const quickInputService = accessor.get(IQuickInputService);
		if (!sessions.length) {
			return;
		}
		const current = sessions.length === 1 ? tagsService.getEntry(sessions[0].sessionId)?.priority : undefined;
		const items: (IQuickPickItem & { priority: number | undefined })[] = [
			...PRIORITY_LABELS.map((label, priority) => ({ label, priority, description: current === priority ? localize('current', "current") : undefined })),
			{ label: localize('noPriorityItem', "No Priority"), priority: undefined },
		];
		const picked = await quickInputService.pick(items, {
			placeHolder: sessions.length === 1
				? localize('pickPriority', "Priority of '{0}'", sessions[0].title.get())
				: localize('pickPriorityMany', "Priority of {0} sessions", sessions.length),
			activeItem: items.find(item => item.priority === current),
		});
		if (picked) {
			tagsService.setPriority(sessions.map(session => session.sessionId), picked.priority);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.editTags',
			title: localize2('editTags', "Tags..."),
			category: SessionsCategories.Sessions,
			icon: Codicon.tag,
			f1: true,
			precondition: SessionsPrototypeTagsEnabled,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.Shift | KeyCode.KeyT,
				when: ContextKeyExpr.and(SessionsPrototypeTagsEnabled, SessionsViewFocusedContext),
			},
			menu: [{ id: SessionItemContextMenuId, group: SessionItemOrganizeMenuGroup, order: 11, when: SessionsPrototypeTagsEnabled }],
		});
	}
	async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
		const sessions = getSessionActionTargets(accessor, context);
		if (!sessions.length) {
			return;
		}
		const tagsService = accessor.get(ISessionTagsService);
		const quickInputService = accessor.get(IQuickInputService);
		const sessionIds = sessions.map(session => session.sessionId);
		const tagsOfSession = sessionIds.map(id => new Set(tagsService.getEntry(id)?.tags ?? []));
		const suggested = new Set(sessionIds.flatMap(id => tagsService.getEntry(id)?.suggestedTags ?? []));
		const initiallyPicked = new Set(tagsService.knownTags.get().filter(tag => tagsOfSession.some(tags => tags.has(tag))));

		type TagItem = IQuickPickItem & { readonly tag: string };
		const store = new DisposableStore();
		const picker = store.add(quickInputService.createQuickPick<TagItem>());
		picker.canSelectMany = true;
		picker.title = sessions.length === 1
			? localize('tagsOf', "Tags of '{0}'", sessions[0].title.get())
			: localize('tagsOfMany', "Tags of {0} sessions", sessions.length);
		picker.placeholder = localize('tagsPlaceholder', "Select tags, or type a new tag and press Enter");
		const toItem = (tag: string): TagItem => {
			const partial = initiallyPicked.has(tag) && !tagsOfSession.every(tags => tags.has(tag));
			return {
				tag,
				label: `#${tag}`,
				iconClass: ThemeIcon.asClassName(suggested.has(tag) ? Codicon.sparkle : Codicon.tag),
				description: suggested.has(tag)
					? localize('suggestedByAgent', "suggested by an agent")
					: partial ? localize('someSessions', "some of the sessions") : undefined,
			};
		};
		const known = tagsService.knownTags.get().map(toItem);
		picker.items = known;
		picker.selectedItems = known.filter(item => initiallyPicked.has(item.tag));
		store.add(picker.onDidChangeValue(value => {
			const tag = normalizeSessionTag(value);
			const selected = picker.selectedItems;
			const items = tag && !known.some(item => item.tag === tag)
				? [{ tag, label: `#${tag}`, iconClass: ThemeIcon.asClassName(Codicon.add), description: localize('newTag', "new tag") }, ...known]
				: known;
			picker.items = items;
			picker.selectedItems = items.filter(item => selected.some(s => s.tag === item.tag));
		}));
		const accepted = await new Promise<readonly string[] | undefined>(resolve => {
			store.add(picker.onDidAccept(() => {
				const typed = normalizeSessionTag(picker.value);
				const tags = new Set(picker.selectedItems.map(item => item.tag));
				// Enter on a typed tag adds it, also when it is not checked.
				if (typed) {
					tags.add(typed);
				}
				resolve([...tags]);
				picker.hide();
			}));
			store.add(picker.onDidHide(() => resolve(undefined)));
			picker.show();
		});
		store.dispose();
		if (!accepted) {
			return;
		}
		const added = accepted.filter(tag => !tagsOfSession.every(tags => tags.has(tag)));
		const removed = [...initiallyPicked].filter(tag => !accepted.includes(tag));
		if (added.length) {
			tagsService.addTags(sessionIds, added);
		}
		if (removed.length) {
			tagsService.removeTags(sessionIds, removed);
		}
		// The user reviewed the tags, so those an agent suggested become theirs.
		tagsService.confirmSuggestions(sessionIds, 'tags');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.acceptSuggestedTags',
			title: localize2('acceptSuggestedTags', "Accept Suggested Tags"),
			category: SessionsCategories.Sessions,
			precondition: SessionsPrototypeTagsEnabled,
			menu: [{ id: SessionItemContextMenuId, group: SessionItemOrganizeMenuGroup, order: 12, when: ContextKeyExpr.and(SessionsPrototypeTagsEnabled, SessionItemHasSuggestedTagsContext) }],
		});
	}
	run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
		const sessions = getSessionActionTargets(accessor, context);
		accessor.get(ISessionTagsService).confirmSuggestions(sessions.map(session => session.sessionId));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.switchView',
			title: localize2('switchView', "Switch Sessions View..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionsPrototypeTagsEnabled,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(ISessionViewsService);
		const quickInputService = accessor.get(IQuickInputService);
		const sessionsView = getActiveSessionsView(accessor);
		const list = sessionsView?.sessionsControl;
		const active = viewsService.activeView.get();
		type ViewItem = IQuickPickItem & { readonly id: string; readonly run?: () => unknown };
		const views: ViewItem[] = viewsService.views.get().map((view, index) => ({
			id: view.id,
			label: view.icon ? `$(${view.icon}) ${view.label}` : view.label,
			description: [
				list ? localize('viewSessionCount', "{0} sessions", list.countSessionsMatchingQuery(parseSessionQuery(view.query))) : undefined,
				index < 9 ? `Alt+${index + 1}` : undefined,
			].filter(part => !!part).join(' · '),
			detail: view.query || undefined,
			ariaLabel: view.label,
		}));
		const separator: IQuickPickSeparator = { type: 'separator' };
		const actions: ViewItem[] = [
			{ id: 'new', label: `$(add) ${localize('newViewItem', "New View...")}`, run: () => sessionsView?.viewsBar?.newView() },
			...(active.id !== ALL_SESSIONS_VIEW_ID ? [
				{ id: 'edit', label: `$(edit) ${localize('editViewItem', "Edit Filter of {0}...", active.label)}`, run: () => sessionsView?.viewsBar?.editQuery(active) },
				{ id: 'group', label: active.groupBy === 'priority' ? `$(list-flat) ${localize('ungroupViewItem', "Stop Grouping {0} by Priority", active.label)}` : `$(list-tree) ${localize('groupViewItem', "Group {0} by Priority", active.label)}`, run: () => viewsService.updateView(active.id, { groupBy: active.groupBy === 'priority' ? undefined : 'priority' }) },
			] : []),
		];
		const picked = await quickInputService.pick<ViewItem>([...views, separator, ...actions], {
			placeHolder: localize('switchViewPlaceholder', "Show the sessions of a saved view"),
			activeItem: views.find(item => item.id === active.id),
			matchOnDetail: true,
		});
		if (picked?.run) {
			await picked.run();
		} else if (picked) {
			viewsService.setActiveView(picked.id);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.newView',
			title: localize2('newSessionsView', "New Sessions View..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionsPrototypeTagsEnabled,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await getActiveSessionsView(accessor)?.viewsBar?.newView();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.prototype.showAllSessions',
			title: localize2('showAllSessionsView', "Show All Sessions"),
			category: SessionsCategories.Sessions,
			precondition: SessionsPrototypeTagsEnabled,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.Alt | KeyCode.Digit0,
				when: ContextKeyExpr.and(SessionsPrototypeTagsEnabled, SessionsViewFocusedContext),
			},
		});
	}
	run(accessor: ServicesAccessor): void {
		accessor.get(ISessionViewsService).setActiveView(ALL_SESSIONS_VIEW_ID);
	}
});

for (let index = 0; index < 9; index++) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `sessions.prototype.showView${index + 1}`,
				title: localize2('showView', "Show Sessions View {0}", index + 1),
				category: SessionsCategories.Sessions,
				precondition: SessionsPrototypeTagsEnabled,
				keybinding: {
					weight: KeybindingWeight.WorkbenchContrib,
					primary: KeyMod.Alt | (KeyCode.Digit1 + index),
					when: ContextKeyExpr.and(SessionsPrototypeTagsEnabled, SessionsViewFocusedContext),
				},
			});
		}
		run(accessor: ServicesAccessor): void {
			const viewsService = accessor.get(ISessionViewsService);
			const view = viewsService.views.get()[index];
			if (view) {
				viewsService.setActiveView(view.id);
			}
		}
	});
}

/** A short label of a session's priority and tags, as rows show them. */
export function formatSessionTagsLabel(priority: number | undefined, tags: readonly string[]): string {
	return [priority !== undefined ? formatSessionPriority(priority) : undefined, ...tags.map(tag => `#${tag}`)].filter(part => !!part).join(' ');
}
