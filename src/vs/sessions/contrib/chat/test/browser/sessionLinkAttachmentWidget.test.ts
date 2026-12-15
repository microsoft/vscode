/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IAction } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IAgentHostConnectionsService, IAgentHostSessionIdentity } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IChatRequestSessionLinkVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { ISessionAgentMergeService } from '../../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { SessionLinkAttachmentWidget } from '../../browser/sessionLinkAttachmentWidget.js';

suite('SessionLinkAttachmentWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const backendSession = URI.parse('copilotcli:/session-1');

	function createWidget(sessions: readonly ISession[], link = URI.parse(buildOpenSessionLinkUri(backendSession))) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			getSessions: () => [...sessions],
			onDidChangeSessions: Event.None,
		}));
		instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({
			resolveSessionResourceIdentity: (resource: URI): IAgentHostSessionIdentity => ({ backendSession: resource.with({ scheme: 'copilotcli' }), backendSessionIsAdvertised: true, connectionAuthority: 'local' }),
		}));
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() { });
		instantiationService.stub(ISessionAgentMergeService, upcastPartial<ISessionAgentMergeService>({
			getConfigurationObservable: () => constObservable(undefined),
		}));
		instantiationService.stub(ISessionsListModelService, upcastPartial<ISessionsListModelService>({
			getStatusIcon: (status, isRead, _isArchived, completedStateIcon) =>
				!isRead ? Codicon.circleFilled : completedStateIcon ?? (status === SessionStatus.Error ? Codicon.error : Codicon.reportQuestion),
		}));
		instantiationService.stub(IProductService, upcastPartial<IProductService>({ urlProtocol: 'code-oss' }));
		// An in-progress session spins, as in the sessions list, where motion is allowed.
		instantiationService.stub(IAccessibilityService, 'isMotionReduced', () => false);
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, upcastPartial<IOpenerService>({
			open: async target => {
				opened.push(target.toString());
				return true;
			},
		}));
		const contextMenus: IAction[][] = [];
		instantiationService.stub(IContextMenuService, upcastPartial<IContextMenuService>({
			showContextMenu: delegate => { contextMenus.push([...delegate.getActions?.() ?? []]); },
		}));
		const copied: string[] = [];
		instantiationService.stub(IClipboardService, upcastPartial<IClipboardService>({
			writeText: async text => { copied.push(text); },
		}));

		const attachment: IChatRequestSessionLinkVariableEntry = { kind: 'sessionLink', id: `sessionLink:${link}`, name: 'Session', value: link };
		const widget = store.add(instantiationService.createInstance(SessionLinkAttachmentWidget, attachment, { shouldFocusClearButton: false, supportsDeletion: true }, document.createElement('div')));
		const codiconClass = (element: Element | null | undefined) => Array.from(element?.classList ?? []).find(className => className.startsWith('codicon-'));
		const render = () => {
			const label = widget.element.querySelector('.chat-attached-context-custom-text')!;
			const status = label.nextElementSibling;
			const glyph = Array.from(status?.children ?? []).findLast(child => !child.hasAttribute('data-icon-fading-out'));
			return {
				leadingIcon: codiconClass(label.previousElementSibling),
				label: label.textContent,
				trailingStatus: !status?.hasAttribute('hidden') ? (glyph?.classList.contains('monaco-pixel-spinner') ? 'spinner' : codiconClass(glyph)) : undefined,
				displayName: widget.displayName,
				ariaLabel: widget.element.ariaLabel,
			};
		};
		return { widget, render, opened, contextMenus, copied };
	}

	test('keeps session identity separate from status and omits the idle and archived adorners', () => {
		const status = observableValue('status', SessionStatus.InProgress);
		const isRead = observableValue('isRead', true);
		const completedStateIcon = observableValue<ThemeIcon | undefined>('completedStateIcon', undefined);
		const title = observableValue('title', 'Fix the login bug');
		const isArchived = observableValue('isArchived', false);
		const session = upcastPartial<ISession>({
			resource: URI.parse('agent-host-copilotcli:/session-1'),
			title,
			status,
			// The sessions list reads a session's row as read when its main chat is, whatever its peer chats are.
			isRead: constObservable(false),
			mainChat: constObservable(upcastPartial<IChat>({ isRead })),
			isArchived,
			completedStateIcon,
			chats: constObservable<readonly IChat[]>([]),
		});
		const { render } = createWidget([session]);

		const inProgress = render();
		status.set(SessionStatus.NeedsInput, undefined);
		const needsInput = render();
		transaction(tx => {
			status.set(SessionStatus.Completed, tx);
			isRead.set(false, tx);
			completedStateIcon.set(Codicon.gitPullRequest, tx);
			title.set('Fixed the login bug', tx);
		});
		const completed = render();
		isRead.set(true, undefined);
		const completedRead = render();
		isArchived.set(true, undefined);
		const archived = render().trailingStatus;
		isArchived.set(false, undefined);
		completedStateIcon.set(undefined, undefined);
		const idle = render().trailingStatus;

		assert.deepStrictEqual({ inProgress, needsInput, completed, completedRead, archived, idle }, {
			inProgress: { leadingIcon: 'codicon-agent', label: 'Fix the login bug', trailingStatus: 'spinner', displayName: 'Fix the login bug', ariaLabel: 'Link to session Fix the login bug, In Progress' },
			needsInput: { leadingIcon: 'codicon-agent', label: 'Fix the login bug', trailingStatus: 'codicon-report-question', displayName: 'Fix the login bug', ariaLabel: 'Link to session Fix the login bug, Needs input' },
			completed: { leadingIcon: 'codicon-agent', label: 'Fixed the login bug', trailingStatus: 'codicon-circle-filled-compact', displayName: 'Fixed the login bug', ariaLabel: 'Link to session Fixed the login bug, Completed' },
			completedRead: { leadingIcon: 'codicon-agent', label: 'Fixed the login bug', trailingStatus: 'codicon-git-pull-request', displayName: 'Fixed the login bug', ariaLabel: 'Link to session Fixed the login bug, Completed' },
			archived: undefined,
			idle: undefined,
		});
	});

	test('shows the chat that a chat link opens, and a session that the window does not know by the name of the link', () => {
		const chat = upcastPartial<IChat>({
			resource: URI.parse('agent-host-copilotcli:/session-1#chat-2'),
			title: constObservable('Review the tests'),
			status: constObservable(SessionStatus.Error),
			isRead: constObservable(true),
			isArchived: constObservable(false),
			completedStateIcon: constObservable(undefined),
		});
		const session = upcastPartial<ISession>({
			resource: URI.parse('agent-host-copilotcli:/session-1'),
			chats: constObservable([chat]),
			workspace: constObservable(undefined),
		});

		assert.deepStrictEqual({
			chat: createWidget([session], URI.parse(buildOpenSessionLinkUri(backendSession, 'chat-2'))).render(),
			unknown: createWidget([]).render(),
		}, {
			chat: { leadingIcon: 'codicon-comment-discussion', label: 'Review the tests', trailingStatus: 'codicon-error-compact', displayName: 'Review the tests', ariaLabel: 'Link to chat Review the tests, Failed' },
			unknown: { leadingIcon: 'codicon-agent', label: 'Session', trailingStatus: undefined, displayName: 'Session', ariaLabel: 'Link to session' },
		});
	});

	test('opens the linked session when clicked, its context menu opens it or copies the link that the sessions list copies, and a middle click removes it', async () => {
		const { widget, opened, contextMenus, copied } = createWidget([]);
		let removed = 0;
		store.add(widget.onDidDelete(() => removed++));

		widget.element.click();
		widget.element.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
		widget.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const actions = contextMenus[0];
		await actions.find(action => action.id === 'chat.sessionLinkAttachment.copyLink')?.run();
		await timeout(0);

		assert.deepStrictEqual({ opened, menu: actions.map(action => action.label), copied, removed }, {
			removed: 1,
			opened: ['agent-host-session://copilotcli/session-1'],
			menu: ['Open Session', '', 'Copy Link'],
			copied: ['code-oss://agents/agent-host-session/copilotcli/session-1'],
		});
	});
});
