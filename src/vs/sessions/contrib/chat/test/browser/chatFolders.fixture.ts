/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatContextPickService } from '../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatInteractivity, IChat, ISession, ISessionCapabilities, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ComponentFixtureContext, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { renderChatWidget } from '../../../../../workbench/test/browser/componentFixtures/chat/chatWidget.fixture.js';
import { ChatFoldersContribution } from '../../browser/chatFolders.contribution.js';

const PRIMARY_FOLDER = URI.file('/Users/dev/work/app');

/** Renders a running chat that works in the given folders besides its primary one, which show as pills in its input. */
async function renderRunningChatWithAddedFolders(context: ComponentFixtureContext, folders: readonly URI[]): Promise<void> {
	const session = upcastPartial<ISession>({
		status: constObservable(SessionStatus.Completed),
		isArchived: constObservable(false),
		isQuickChat: constObservable(false),
		capabilities: constObservable(upcastPartial<ISessionCapabilities>({ supportsChatFolders: true })),
	});
	await renderChatWidget(context, {
		height: 420,
		hostLayoutMode: 'listOnly',
		agentHostSession: true,
		messages: [{
			user: 'Update the docs for the new settings.',
			assistant: [{ kind: 'markdown', text: 'The settings docs are updated in `docs/settings.md`.' }],
		}],
		decorateInputPart: (_inputPart, instantiationService) => {
			context.disposableStore.add(new ChatFoldersContribution(
				upcastPartial<IChatContextPickService>({ registerChatContextItem: () => Disposable.None }),
				instantiationService.invokeFunction(accessor => accessor.get(IChatWidgetService)),
				upcastPartial<ISessionsManagementService>({
					onDidChangeSessions: Event.None,
					getSessionForChatResource: resource => ({
						session,
						chat: upcastPartial<IChat>({ resource, status: constObservable(SessionStatus.Completed), isArchived: constObservable(false), interactivity: constObservable(ChatInteractivity.Full), ownWorkingDirectories: constObservable([PRIMARY_FOLDER, ...folders]) }),
					}),
				}),
				upcastPartial<IFileDialogService>({}),
				upcastPartial<IWorkspaceTrustRequestService>({}),
				upcastPartial<INotificationService>({}),
				instantiationService,
				instantiationService.invokeFunction(accessor => accessor.get(ILabelService)),
				instantiationService.invokeFunction(accessor => accessor.get(IUriIdentityService)),
				NullTelemetryService,
			));
		},
	});
	await waitForFixtureDomCondition(context.container, () => context.container.querySelectorAll('.chat-folders-container .chat-attached-context-attachment').length >= folders.length, context.disposableStore);
}

export default defineThemedFixtureGroup({ path: 'sessions/chat/' }, {
	RunningChatWithAddedFolder: defineComponentFixture({
		render: context => renderRunningChatWithAddedFolders(context, [URI.file('/Users/dev/work/docs')]),
	}),
	RunningChatWithAddedFolders: defineComponentFixture({
		render: context => renderRunningChatWithAddedFolders(context, [URI.file('/Users/dev/work/docs'), URI.file('/Users/dev/work/website')]),
	}),
});
