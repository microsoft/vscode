/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { renderAsPlaintext } from '../../../../../base/browser/markdownRenderer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { getChatSessionArchiveActionPresentation, getChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ISessionOpenOptions, openSession } from './agentSessionsOpener.js';
import { IAgentSession, isAgentHostAgentSessionItem, isLocalAgentSessionItem } from './agentSessionsModel.js';
import { IAgentSessionsService } from './agentSessionsService.js';
import { AgentSessionsSorter, groupAgentSessionsByDate, groupAgentSessionsByRepository, type IAgentSessionsFilter, sessionDateFromNow } from './agentSessionsViewer.js';
import { AGENT_SESSION_DELETE_ACTION_ID, AGENT_SESSION_RENAME_ACTION_ID } from './agentSessions.js';
import { AgentSessionsFilter, AgentSessionsGrouping } from './agentSessionsFilter.js';

interface ISessionPickItem extends IQuickPickItem {
	readonly session: IAgentSession;
}

export interface IAgentSessionArchiveButtons {
	readonly archive: IQuickInputButton;
	readonly unarchive: IQuickInputButton;
}

export function createAgentSessionArchiveButtons(configurationService: IConfigurationService): IAgentSessionArchiveButtons {
	const presentation = getChatSessionArchiveActionPresentation(getChatSessionArchiveActionWording(configurationService));
	return {
		archive: {
			iconClass: ThemeIcon.asClassName(presentation.archive.icon),
			tooltip: presentation.archive.title.value,
		},
		unarchive: {
			iconClass: ThemeIcon.asClassName(presentation.unarchive.icon),
			tooltip: presentation.unarchive.title.value,
		},
	};
}

export const renameButton: IQuickInputButton = {
	iconClass: ThemeIcon.asClassName(Codicon.edit),
	tooltip: localize('renameSession', "Rename")
};

export const deleteButton: IQuickInputButton = {
	iconClass: ThemeIcon.asClassName(Codicon.trash),
	tooltip: localize('deleteSession', "Delete")
};

function getSessionDescription(session: IAgentSession): string {
	const descriptionText = typeof session.description === 'string' ? session.description : session.description ? renderAsPlaintext(session.description) : undefined;
	const timeAgo = sessionDateFromNow(session.timing.created);
	const descriptionParts = [descriptionText, session.providerLabel, timeAgo].filter(part => !!part);

	return descriptionParts.join(' • ');
}

export function getSessionButtons(session: IAgentSession, archiveButtons: IAgentSessionArchiveButtons): IQuickInputButton[] {
	const buttons: IQuickInputButton[] = [];

	if (isLocalAgentSessionItem(session)) {
		buttons.push(renameButton);
		buttons.push(deleteButton);
	} else if (isAgentHostAgentSessionItem(session)) {
		buttons.push(renameButton);
	}
	buttons.push(session.isArchived() ? archiveButtons.unarchive : archiveButtons.archive);

	return buttons;
}

export function shouldShowSessionInPicker(session: IAgentSession, filter: IAgentSessionsFilter): boolean {
	return !session.isArchived() && !filter.exclude(session);
}

export interface IAgentSessionsPickerOptions {
	overrideSessionOpen?(session: IAgentSession, openOptions?: ISessionOpenOptions): Promise<void>;
}

export class AgentSessionsPicker {

	constructor(
		private readonly anchor: HTMLElement | undefined,
		private readonly options: IAgentSessionsPickerOptions | undefined,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) { }

	async pickAgentSession(token: CancellationToken): Promise<void> {
		if (token.isCancellationRequested) {
			return;
		}

		const disposables = new DisposableStore();
		const picker = disposables.add(this.quickInputService.createQuickPick<ISessionPickItem>({ useSeparators: true }));
		const filter = disposables.add(this.instantiationService.createInstance(AgentSessionsFilter, {}));

		picker.anchor = this.anchor;
		picker.items = this.createPickerItems(filter);
		picker.canAcceptInBackground = true;
		picker.placeholder = localize('chatAgentPickerPlaceholder', "Search agent sessions by name");

		disposables.add(picker.onDidAccept(e => {
			const pick = picker.selectedItems[0];
			if (pick) {
				const openOptions: ISessionOpenOptions = {
					sideBySide: e.inBackground,
					editorOptions: {
						preserveFocus: e.inBackground,
						pinned: e.inBackground
					}
				};

				if (this.options?.overrideSessionOpen) {
					this.options.overrideSessionOpen(pick.session, openOptions);
				} else {
					this.instantiationService.invokeFunction(openSession, pick.session, openOptions);
				}
			}

			if (!e.inBackground) {
				picker.hide();
			}
		}));

		disposables.add(picker.onDidTriggerItemButton(async e => {
			const session = e.item.session;

			let reopenResolved: boolean = false;
			if (e.button === renameButton) {
				reopenResolved = true;
				await this.commandService.executeCommand(AGENT_SESSION_RENAME_ACTION_ID, session);
			} else if (e.button === deleteButton) {
				reopenResolved = true;
				await this.commandService.executeCommand(AGENT_SESSION_DELETE_ACTION_ID, session);
			} else {
				const newArchivedState = !session.isArchived();
				session.setArchived(newArchivedState);
			}

			if (reopenResolved) {
				await this.agentSessionsService.model.resolve(session.providerType);
				this.pickAgentSession(token);
			} else {
				picker.items = this.createPickerItems(filter);
			}
		}));

		disposables.add(token.onCancellationRequested(() => picker.hide()));
		disposables.add(picker.onDidHide(() => disposables.dispose()));
		picker.show();
	}

	private createPickerItems(filter: AgentSessionsFilter): (ISessionPickItem | IQuickPickSeparator)[] {
		const sortBy = filter.sortResults();
		const groupBy = filter.groupResults();

		// use the same sorter as the viewer so sort order matches
		// sortBy may be undefined (default Created) — only wrap in a fn when defined
		const sorter = new AgentSessionsSorter(sortBy ? () => sortBy : undefined);

		const sessions = this.agentSessionsService.model.sessions
			.filter(session => shouldShowSessionInPicker(session, filter))
			.sort(sorter.compare.bind(sorter));

		const items: (ISessionPickItem | IQuickPickSeparator)[] = [];

		if (groupBy === AgentSessionsGrouping.Repository) {
			// group by repository, same as the viewer
			const grouped = groupAgentSessionsByRepository(sessions);
			for (const { label, sessions: groupSessions } of grouped) {
				if (groupSessions.length > 0) {
					items.push({ type: 'separator', label });
					items.push(...groupSessions.map(session => this.toPickItem(session)));
				}
			}
		} else {
			// default: group by date (respects the sortBy so section buckets match the viewer)
			const groupedSessions = groupAgentSessionsByDate(sessions, sortBy);
			for (const group of groupedSessions.values()) {
				if (group.sessions.length > 0) {
					items.push({ type: 'separator', label: group.label });
					items.push(...group.sessions.map(session => this.toPickItem(session)));
				}
			}
		}

		return items;
	}

	private toPickItem(session: IAgentSession): ISessionPickItem {
		const description = getSessionDescription(session);
		const buttons = getSessionButtons(session, createAgentSessionArchiveButtons(this.configurationService));

		return {
			id: session.resource.toString(),
			label: session.label,
			tooltip: session.tooltip,
			description,
			iconClass: ThemeIcon.asClassName(session.icon),
			buttons,
			session
		};
	}
}
